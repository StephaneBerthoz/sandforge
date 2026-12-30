/**
 * The automatic masking template, "Recognized personal fields" (`tpl-auto-personal`):
 * the template a masking run in the mode `everything` goes with. It holds no
 * rule of its own. A run plans them in the org it masks, from the
 * personal-data inventory of its objects with every field the mode covers
 * (`everyPersonalField`), each with the method the product gives a personal
 * field (`suggestMaskingRule`): the fields the detector names by name, type
 * or the values of a sample, the fields the org classifies, the names of
 * people and companies, every part of an address, the birthdates, the long
 * texts, what a task, an event, a case or an email is about, and every other
 * text of one line, read as a copy reads it (`oneLineTextsInPlace.ts`).
 *
 * A field field-level security hides from the connected user is not in the
 * describe, so not found, and not masked: a field the org classifies that way
 * is named, and so are the first and the last name of people, which every
 * person has. The plan says the others cannot be.
 */

import type {
  AnonymizationTemplateRule,
  AutomaticMaskingPlan,
  ListedAnonymizationTemplate,
  PiiInventoryObjectScan,
} from '@sandforge/shared';
import { AUTO_PERSONAL_TEMPLATE_ID, neverMasked } from '@sandforge/shared';

import {
  NO_FIELD_FOUND,
  NO_FIELD_LISTED,
  type ToolingRead,
} from '../../core/precheck/fieldDefinitions.js';
import { readClassifiedObjects, writableObjectsOf } from '../../core/precheck/classifiedObjects.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import type { InventoryDetector } from './PersonalDataInventory.js';
import { inventoryPersonalData } from './PersonalDataInventory.js';
import { ONE_LINE_PATTERN, withoutThoseOfAContact } from './oneLineTextsInPlace.js';
import { otherPersonalObjects, type OtherObjectsRead } from './otherPersonalObjects.js';
import type { OrgSession } from './RecordRemoval.js';

/** The automatic template as the list of templates gives it: no rule until a run plans them. */
export const AUTO_PERSONAL_TEMPLATE: ListedAnonymizationTemplate = {
  id: AUTO_PERSONAL_TEMPLATE_ID,
  name: 'Recognized personal fields (automatic)',
  description:
    'Masks what SandForge recognizes as personal on the objects of the run, read from the org at ' +
    'Preview and Apply: names of people and companies, emails, phones, addresses, birthdates, ' +
    'websites, the fields the org classifies, long texts and the subjects of tasks, events, ' +
    'cases and emails (Redact). Another text of one line loses only what proves to be personal ' +
    'data; an External ID, a unique field and a field it does not recognize keep their values.',
  complianceFramework: 'custom',
  rules: [],
  automatic: true,
};

/** Whether a template is the automatic one, whose rules a run draws from the org. */
export function isAutomaticTemplate(template: Pick<ListedAnonymizationTemplate, 'id'>): boolean {
  return template.id === AUTO_PERSONAL_TEMPLATE_ID;
}

/**
 * The activities of the people the templates that ship mask: their subjects
 * and their texts are written about them, and kept their names, their
 * addresses and their numbers under a masking of everything.
 */
const ACTIVITIES = ['Task', 'Event'] as const;

/**
 * The objects the automatic template masks when a run names none: those the
 * templates that ship mask, each once, in the order they first name it, then
 * the tasks and the events, which no template that ships has a rule for.
 *
 * @param shipped - The templates that ship.
 */
export function defaultAutomaticObjects(
  shipped: ReadonlyArray<Pick<ListedAnonymizationTemplate, 'rules'>>,
): string[] {
  const named = shipped.flatMap(({ rules }) =>
    rules.map((rule) => rule.fieldPattern.split('.')[0] ?? ''),
  );
  const objects = new Map<string, string>();
  for (const object of [...named, ...ACTIVITIES]) {
    if (!objects.has(object.toLowerCase())) objects.set(object.toLowerCase(), object);
  }
  return [...objects.values()];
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
 * With no object named, the run masks the objects of `shippedObjects`
 * ({@link defaultAutomaticObjects}), and those of the org that it may write
 * where the org classifies at least one field (`readClassifiedObjects`), each
 * said to come from it. The others that hold personal fields are named, and
 * left (`otherPersonalObjects`).
 *
 * @param org - The org; its global describe lists what the run may write.
 * @param detector - The pre-flight detector.
 * @param request - The org, and the objects the run names; none, the
 *   objects of `shippedObjects` and those the org classifies.
 * @param shippedObjects - The objects the templates that ship mask.
 * @param tooling - The org's Tooling reads, for its classification.
 * @param others - How the org's other objects are looked for; not at all when absent.
 */
export async function planAutomaticTemplate(
  org: Pick<OrgSession, 'describe' | 'query'> & Partial<Pick<OrgSession, 'describeGlobal'>>,
  detector: InventoryDetector,
  request: { orgId: string; objects?: readonly string[] },
  shippedObjects: readonly string[],
  tooling?: ToolingRead,
  others?: OtherObjectsRead,
): Promise<PlannedAutomaticTemplate> {
  const conn = globalReadOnce(org);
  const defaultObjects = request.objects === undefined || request.objects.length === 0;
  const classified =
    defaultObjects && tooling ? await automaticObjectsOf(conn, tooling, shippedObjects) : undefined;
  const objects = defaultObjects
    ? (classified?.objects ?? [...shippedObjects])
    : [...(request.objects ?? [])];
  const inventory = await inventoryPersonalData(
    conn,
    detector,
    { orgId: request.orgId, objects, everything: true },
    undefined,
    tooling,
  );
  const drawn: AnonymizationTemplateRule[] = [];
  /** Of these, those on a text of one line, which holds personal data or does not. */
  const ofOneLine = new Set<AnonymizationTemplateRule>();
  const plan: AutomaticMaskingPlan = {
    objects: [],
    defaultObjects,
    rules: [],
    hidden: [],
    unwritable: [],
    unread: [],
    classificationRefused: [],
    toolingRequests: (inventory.classificationRequests ?? 0) + (classified?.requests ?? 0),
    ...(classified && classified.classified.length > 0
      ? { classifiedObjects: [...classified.classified] }
      : {}),
    ...(classified?.unread !== undefined ? { classifiedObjectsUnread: classified.unread } : {}),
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
    const names = (scan.hiddenNames ?? []).map((fieldApiName) => ({
      objectApiName: scan.objectApiName,
      fieldApiName,
    }));
    if (names.length > 0) plan.hiddenNames = [...(plan.hiddenNames ?? []), ...names];
    const choices = (scan.optOuts ?? []).map((fieldApiName) => ({
      objectApiName: scan.objectApiName,
      fieldApiName,
    }));
    if (choices.length > 0) plan.optOuts = [...(plan.optOuts ?? []), ...choices];
    if (
      scan.recordsArePeople &&
      scan.fields.some((field) => field.fieldApiName === 'Name' && field.suggestedRule)
    ) {
      plan.personObjects = [...(plan.personObjects ?? []), scan.objectApiName];
    }
    const keys = (scan.keysLeft ?? []).map((fieldApiName) => ({
      objectApiName: scan.objectApiName,
      fieldApiName,
    }));
    if (keys.length > 0) plan.keysLeft = [...(plan.keysLeft ?? []), ...keys];
    const encrypted = (scan.encryptedLeft ?? []).map((fieldApiName) => ({
      objectApiName: scan.objectApiName,
      fieldApiName,
    }));
    if (encrypted.length > 0) plan.encryptedLeft = [...(plan.encryptedLeft ?? []), ...encrypted];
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
      const rule: AnonymizationTemplateRule = {
        fieldPattern: `${scan.objectApiName}.${field.fieldApiName}`,
        ruleType: field.suggestedRule.ruleType,
        description: '',
        ...(field.suggestedRule.config ? { config: { ...field.suggestedRule.config } } : {}),
      };
      drawn.push(rule);
      if (field.pattern === ONE_LINE_PATTERN) ofOneLine.add(rule);
    }
  }
  // An org that lists no field of any object it is asked by name says nothing
  // by finding none among the others.
  const { classificationRefused: refused } = plan;
  const silent =
    refused.length > 0 &&
    refused.length === plan.objects.length &&
    refused.every(({ message }) => message === NO_FIELD_LISTED);
  if (classified !== undefined && classified.unread === undefined && silent) {
    plan.classifiedObjectsUnread = NO_FIELD_FOUND;
  }
  const rules = withoutThoseOfAContact(drawn, ofOneLine);
  plan.rules = rules.map((r) => ({ fieldPattern: r.fieldPattern, ruleType: r.ruleType }));
  sortClassifiedObjects(
    plan,
    rules.filter((rule) => !ofOneLine.has(rule)),
  );
  const { describeGlobal } = conn;
  if (defaultObjects && others !== undefined && describeGlobal !== undefined) {
    const reads = { describe: conn.describe, describeGlobal };
    Object.assign(plan, await otherPersonalObjects(reads, detector, objects, others));
  }
  return { template: withAutomaticRules(rules), plan };
}

/** `org`, its global describe asked once however often it is read. */
function globalReadOnce<
  T extends Pick<OrgSession, 'describe' | 'query'> & Partial<Pick<OrgSession, 'describeGlobal'>>,
>(org: T): Pick<OrgSession, 'describe' | 'query'> & Partial<Pick<OrgSession, 'describeGlobal'>> {
  let global: Promise<unknown> | undefined;
  return {
    describe: (objectApiName) => org.describe(objectApiName),
    query: (soql) => org.query(soql),
    ...(org.describeGlobal ? { describeGlobal: () => (global ??= org.describeGlobal!()) } : {}),
  };
}

/**
 * The objects added for the org's classification, said masked only when a
 * rule masks a field of them. Read live, an object whose one classified field
 * field-level security hid was said "masked beside the others", no rule
 * touching it, the line after it naming that field hidden, not masked.
 *
 * @param recognized - The rules on personal fields: a text of one line read
 *   for what it may hold says nothing of the field the org classifies.
 */
function sortClassifiedObjects(
  plan: AutomaticMaskingPlan,
  recognized: ReadonlyArray<{ fieldPattern: string }>,
): void {
  const added = plan.classifiedObjects ?? [];
  if (added.length === 0) return;
  const ruled = new Set(recognized.map((r) => r.fieldPattern.split('.')[0]?.toLowerCase()));
  const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
  const masked = added.filter((o) => ruled.has(o.toLowerCase()));
  const unmasked = added
    .filter((o) => !ruled.has(o.toLowerCase()))
    .map((objectApiName) => ({
      objectApiName,
      reason: plan.unread.some((u) => same(u.objectApiName, objectApiName))
        ? ('unread' as const)
        : plan.hidden.some((h) => same(h.objectApiName, objectApiName))
          ? ('hidden' as const)
          : ('unwritable' as const),
    }));
  if (masked.length > 0) plan.classifiedObjects = masked;
  else delete plan.classifiedObjects;
  if (unmasked.length > 0) plan.classifiedObjectsUnmasked = unmasked;
}

/** The objects the automatic template masks when a run names none, and where each comes from. */
export interface AutomaticObjects {
  /** The shipped objects, then those the org classifies a field of. */
  objects: string[];
  /** Those of `objects` taken because the org classifies at least one of their fields. */
  classified: string[];
  /** The Tooling requests the search sent. */
  requests: number;
  /** Why the search could not be made, or was refused part way: said, and the shipped objects stand. */
  unread?: string;
}

/**
 * The objects the automatic template masks when a run names none: those the
 * templates that ship mask, then those of the org a run may write where the
 * org classifies at least one field — its global describe, then the search
 * by `IN` lists (`readClassifiedObjects`), but for those no masking writes
 * (`neverMasked`), whatever the org classifies of them. A refusal of either
 * is said, and the shipped objects stand.
 *
 * @param conn - The org; its global describe lists what a run may write.
 * @param tooling - The org's Tooling reads.
 * @param shipped - The objects the templates that ship mask.
 */
export async function automaticObjectsOf(
  conn: Partial<Pick<OrgSession, 'describeGlobal'>>,
  tooling: ToolingRead,
  shipped: readonly string[],
): Promise<AutomaticObjects> {
  const none = (unread: string): AutomaticObjects => ({
    objects: [...shipped],
    classified: [],
    requests: 0,
    unread,
  });
  if (conn.describeGlobal === undefined) {
    return none('The session cannot list the objects of the org.');
  }
  let writable: string[];
  try {
    writable = writableObjectsOf(await conn.describeGlobal());
  } catch (err: unknown) {
    return none(extractErrorMessage(err));
  }
  const taken = new Set(shipped.map((name) => name.toLowerCase()));
  const search = await readClassifiedObjects(
    tooling,
    // An org that classifies a field of its users as personal had them masked.
    writable.filter((name) => !taken.has(name.toLowerCase()) && neverMasked(name) === undefined),
  );
  return {
    objects: [...shipped, ...search.objects],
    classified: search.objects,
    requests: search.requests,
    ...(search.refused.length > 0 ? { unread: search.refused.join(' ') } : {}),
  };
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

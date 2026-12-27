/**
 * What a masking template leaves in clear: of the objects it masks in an
 * org, the personal fields none of its rules masks.
 *
 * The personal data inventory reads those objects — a describe, and a
 * bounded sample of the last records — and lists the fields that hold
 * personal data, detected from their names, types and values, the parts of
 * an address among them, which no detector names. A field the
 * template's rules mask is covered; so is, on a person account, a field its
 * Contact rules mask there (`personAccountRules`), and a field only a person
 * account holds that the run's own detection overwrites. Every other field the
 * inventory lists is left, and each one a run can write is given the rule the
 * inventory proposes for it, for a copy of the template.
 *
 * A read only: field names and counts leave it, never a value.
 */

import type {
  AnonymizationTemplateRule,
  HiddenClassifiedField,
  MaskingTemplateFileRule,
  MaskingTemplateGaps,
  PiiInventoryObjectScan,
} from '@sandforge/shared';
import { COMPLIANCE_MAX_OBJECTS, isPersonAccountField } from '@sandforge/shared';

import { ACCOUNT, CONTACT } from '../../core/common/platformRecords.js';
import { isAddressPartNamed, isCustomAddressPart } from './everyPersonalField.js';
import { inventoryPersonalData, type InventoryDetector } from './PersonalDataInventory.js';
import {
  PERSON_ACCOUNT_FLAG,
  contactFieldHeldIn,
  personAccountRules,
} from './personAccountMasking.js';
import { detectPersonalData } from './personalDataFields.js';
import type { OrgSession } from './RecordRemoval.js';
import type { ToolingRead } from '../../core/precheck/fieldDefinitions.js';

/** What the read is asked: the org, the template, and the objects a run of one object names. */
export interface TemplateGapsRequest {
  orgId: string;
  template: { id: string; rules: readonly AnonymizationTemplateRule[] };
  /** The objects a run is given, `--object`'s; every object the template masks when absent. */
  objects?: readonly string[];
}

/** The object before the dot of a rule's `Object.Field`, or none for a wildcard. */
function objectOf(rule: AnonymizationTemplateRule): string | undefined {
  const at = rule.fieldPattern.indexOf('.');
  return at > 0 ? rule.fieldPattern.slice(0, at) : undefined;
}

/** The fields the rules mask on an object, lowercased, whatever case the rules name it in. */
function ruleFieldsOn(
  rules: readonly AnonymizationTemplateRule[],
  objectApiName: string,
): Set<string> {
  const prefix = `${objectApiName.toLowerCase()}.`;
  return new Set(
    rules
      .filter((rule) => rule.fieldPattern.toLowerCase().startsWith(prefix))
      .map((rule) => rule.fieldPattern.slice(prefix.length).toLowerCase()),
  );
}

/**
 * An org session that counts the requests it sends and asks each object's
 * describe once: whether the org has person accounts, then the inventory of
 * Account, read one describe.
 */
function countedSession(conn: Pick<OrgSession, 'describe' | 'query'>): {
  session: Pick<OrgSession, 'describe' | 'query'>;
  requests: () => number;
} {
  let requests = 0;
  const described = new Map<string, Promise<unknown>>();
  return {
    session: {
      describe: (objectApiName: string) => {
        let answer = described.get(objectApiName);
        if (answer === undefined) {
          requests += 1;
          answer = conn.describe(objectApiName);
          described.set(objectApiName, answer);
        }
        return answer as ReturnType<OrgSession['describe']>;
      },
      query: (soql: string) => {
        requests += 1;
        return conn.query(soql);
      },
    },
    requests: () => requests,
  };
}

/** Whether the org has person accounts: its Account has `IsPersonAccount`. A refused describe says none. */
async function hasPersonAccounts(session: Pick<OrgSession, 'describe'>): Promise<boolean> {
  try {
    const described: unknown = await session.describe(ACCOUNT);
    const fields =
      typeof described === 'object' && described !== null && 'fields' in described
        ? described.fields
        : undefined;
    return (
      Array.isArray(fields) &&
      fields.some(
        (f: unknown) =>
          typeof f === 'object' && f !== null && 'name' in f && f.name === PERSON_ACCOUNT_FLAG,
      )
    );
  } catch {
    return false;
  }
}

/**
 * Whether a field of a person account is a part of its address the run's own
 * detection leaves (`personAccountMasking`): one of a custom address, or one
 * the detector does not name on the contact, `Home_City__pc`.
 */
function addressTheRunLeaves(
  detector: InventoryDetector,
  { fieldApiName, label, pattern }: PiiInventoryObjectScan['fields'][number],
): boolean {
  if (isCustomAddressPart(fieldApiName)) return true;
  if (pattern !== 'address' || !isAddressPartNamed(fieldApiName)) return false;
  const name = contactFieldHeldIn(fieldApiName) ?? fieldApiName;
  return detectPersonalData(detector, CONTACT, [{ name, label, type: 'string' }]).length === 0;
}

/** The fields of one object the template leaves, and the rules a copy adds for them. */
function gapsOf(
  object: PiiInventoryObjectScan,
  rules: readonly AnonymizationTemplateRule[],
  personAccounts: boolean,
  detector: InventoryDetector,
): {
  uncovered: PiiInventoryObjectScan['fields'];
  proposed: MaskingTemplateFileRule[];
  hidden: HiddenClassifiedField[];
} {
  const covered = ruleFieldsOn(rules, object.objectApiName);
  const onPersons = personAccounts && object.objectApiName.toLowerCase() === ACCOUNT.toLowerCase();
  if (onPersons) {
    for (const field of ruleFieldsOn(personAccountRules(rules), ACCOUNT)) covered.add(field);
  }
  const uncovered = object.fields.filter((field) => {
    if (covered.has(field.fieldApiName.toLowerCase())) return false;
    // Overwritten by the run's own reading of a person account's fields,
    // which names them from their names and types — but for the parts of its
    // address, which this read alone adds.
    return !(
      onPersons &&
      !addressTheRunLeaves(detector, field) &&
      isPersonAccountField(field.fieldApiName) &&
      field.detectedBy !== 'content' &&
      field.suggestedRule !== undefined
    );
  });
  const proposed = uncovered.flatMap((field) =>
    field.suggestedRule === undefined
      ? []
      : [
          {
            fieldPattern: `${object.objectApiName}.${field.fieldApiName}`,
            ruleType: field.suggestedRule.ruleType,
            ...(field.suggestedRule.config ? { config: field.suggestedRule.config } : {}),
          },
        ],
  );
  // Classified by the org and hidden from the connected user: never read, so
  // in no field above. One a rule names is the run's refusal to say, as any
  // field the user cannot see; one none names is left, and no rule is
  // proposed for it, which the run could not write.
  const hidden = (object.hiddenClassified ?? []).filter(
    (field) => !covered.has(field.fieldApiName.toLowerCase()),
  );
  return { uncovered, proposed, hidden };
}

/**
 * Of the objects a template masks in an org, the personal fields it leaves.
 *
 * The objects are those its rules name, in the order they first name them,
 * Account added in an org with person accounts when its Contact rules mask
 * a person account's fields — the objects its run plans. Asked with objects,
 * those alone. At most {@link COMPLIANCE_MAX_OBJECTS} are read, as an
 * inventory reads, and the others are named.
 *
 * @param conn - The org.
 * @param detector - The personal data detector.
 * @param request - The org, the template, and the objects of a run of one object.
 * @param now - When the read ran (injected by tests).
 * @param tooling - The org's Tooling reads, through which the inventory reads
 *   how the org classifies the fields in Setup: a field it classifies as
 *   personal is named whatever its name says. Without it, the detector alone.
 */
export async function readTemplateGaps(
  conn: Pick<OrgSession, 'describe' | 'query'>,
  detector: InventoryDetector,
  request: TemplateGapsRequest,
  now: () => Date = () => new Date(),
  tooling?: ToolingRead,
): Promise<MaskingTemplateGaps> {
  const { session, requests } = countedSession(conn);
  const rules = request.template.rules;
  const named: string[] = [];
  for (const rule of rules) {
    const object = objectOf(rule);
    if (object && !named.some((n) => n.toLowerCase() === object.toLowerCase())) named.push(object);
  }
  const namesAccount = named.some((n) => n.toLowerCase() === ACCOUNT.toLowerCase());
  const derives = personAccountRules(rules).length > 0;

  const asked = request.objects?.map(
    (o) => named.find((n) => n.toLowerCase() === o.toLowerCase()) ?? o,
  );
  const candidates = asked ?? [...named];
  const readsAccount = candidates.some((o) => o.toLowerCase() === ACCOUNT.toLowerCase());
  const personAccounts =
    (readsAccount || (asked === undefined && derives && !namesAccount)) &&
    (await hasPersonAccounts(session));
  if (asked === undefined && derives && !namesAccount && personAccounts) candidates.push(ACCOUNT);

  const read = candidates.slice(0, COMPLIANCE_MAX_OBJECTS);
  const inventory = await inventoryPersonalData(
    session,
    detector,
    { orgId: request.orgId, objects: read, addressParts: true },
    now,
    tooling,
  );

  const proposed: MaskingTemplateFileRule[] = [];
  const objects: MaskingTemplateGaps['objects'] = inventory.objects.map((object) => {
    if (object.status === 'failed') return object;
    const gaps = gapsOf(object, rules, personAccounts, detector);
    proposed.push(...gaps.proposed);
    return {
      status: 'scanned',
      objectApiName: object.objectApiName,
      label: object.label,
      sampled: object.sampled,
      personal: object.fields.length,
      uncovered: gaps.uncovered,
      ...(gaps.hidden.length > 0 ? { hiddenClassified: gaps.hidden } : {}),
      ...(object.sampleError !== undefined ? { sampleError: object.sampleError } : {}),
      ...(object.classificationError !== undefined
        ? { classificationError: object.classificationError }
        : {}),
    };
  });

  return {
    orgId: request.orgId,
    templateId: request.template.id,
    scannedAt: inventory.scannedAt,
    sampleSize: inventory.sampleSize,
    objects,
    notRead: candidates.slice(COMPLIANCE_MAX_OBJECTS),
    proposed,
    requests: requests() + (inventory.classificationRequests ?? 0),
  };
}

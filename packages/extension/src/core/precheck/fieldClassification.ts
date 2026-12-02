import type { OrgFieldClassification, PiiClassification } from '@sandforge/shared';

import type { FieldDefinitionFacts, ObjectFieldDefinitions } from './fieldDefinitions.js';

/**
 * Which fields the org's own classification designates as personal, and the
 * class it gives each in the detector's words: the one rule the personal-data
 * inventory, the erasure of a person, Forge and Autopilot read the facts of
 * `FieldDefinition` by (`readFieldDefinitions`), so none of them ever
 * disagrees with another about a field an admin classified.
 *
 * An admin classifies a field in Setup twice over: Compliance Categorization
 * (`ComplianceGroup`), the laws or kinds of data it falls under, and Data
 * Sensitivity Level (`SecurityClassification`). The detector reads names,
 * types and values; a custom field with a neutral name that an admin put in
 * GDPR was neither listed nor masked.
 *
 * Pure: no read, no clock. The reads are `readFieldDefinitions`'.
 */

/**
 * The class each compliance group gives a field. HIPAA covers health data,
 * PCI card data; the others are about a person. The org answers the groups
 * as it holds them, in its own order (`PII;GDPR` for a field deployed
 * `GDPR;PII`), and in its own case is not promised: they are matched whatever
 * the case.
 */
const GROUP_CLASS: Readonly<Record<string, PiiClassification>> = {
  hipaa: 'PHI',
  pci: 'PCI',
  gdpr: 'PII',
  ccpa: 'PII',
  pii: 'PII',
  coppa: 'PII',
  personalinfo: 'PII',
};

/**
 * Which class wins when a field is in groups of more than one class: health
 * data first, the special category the laws protect most, then card data,
 * then personal data.
 */
const CLASS_RANK: readonly PiiClassification[] = ['PHI', 'PCI', 'PII'];

/**
 * The sensitivity levels that say a field is not sensitive. The org's list of
 * levels is the admin's to edit: Salesforce ships Public, Internal,
 * Confidential, Restricted and MissionCritical, and an admin may rename them
 * or add others. Any level but these two — one this rule has never heard of
 * included — counts as sensitive: a level an admin added is more likely a
 * stricter one than a laxer one, and a field taken for sensitive by mistake is
 * masked where one taken for harmless would be copied in clear.
 */
export const NON_SENSITIVE_LEVELS: readonly string[] = ['Public', 'Internal'];

/**
 * The class the org's classification gives a field: from its compliance
 * groups first, and from a sensitive level when it is in no group. A group
 * this rule does not know — the org's list may grow — gives PII: a field an
 * admin put in a compliance group is about someone.
 *
 * @returns `undefined` when the org classifies the field as nothing personal:
 *   in no group, and with no level or a `Public` or `Internal` one.
 */
export function classOfOrgClassification(
  facts: Pick<FieldDefinitionFacts, 'complianceGroups' | 'securityClassification'>,
): PiiClassification | undefined {
  if (facts.complianceGroups.length > 0) {
    const classes = new Set(
      facts.complianceGroups.map((group) => GROUP_CLASS[group.toLowerCase()] ?? 'PII'),
    );
    return CLASS_RANK.find((rank) => classes.has(rank)) ?? 'PII';
  }
  const level = facts.securityClassification?.trim();
  if (level === undefined || level === '') return undefined;
  const harmless = NON_SENSITIVE_LEVELS.some(
    (known) => known.toLowerCase() === level.toLowerCase(),
  );
  return harmless ? undefined : 'Confidential';
}

/**
 * How the org classifies a field, when the classification designates it as
 * personal: its groups and level as the org writes them, and their class.
 */
export function orgClassificationOf(
  facts: Pick<FieldDefinitionFacts, 'complianceGroups' | 'securityClassification'>,
): OrgFieldClassification | undefined {
  const classification = classOfOrgClassification(facts);
  if (classification === undefined) return undefined;
  return {
    complianceGroups: [...facts.complianceGroups],
    ...(facts.securityClassification !== undefined
      ? { sensitivityLevel: facts.securityClassification }
      : {}),
    classification,
  };
}

/**
 * The field of Contact a person account's field of Account stands for:
 * `<X>__pc` for the custom `<X>__c`, `Person<X>` for the standard `<X>`.
 *
 * Read live on an org with person accounts, the `FieldDefinition` of Account
 * lists `PersonEmail`, `PersonDepartment` and `<X>__pc` without the
 * classification an admin gave their Contact fields: the classification is
 * Contact's, and is read there.
 *
 * @returns `undefined` for a field of Account that stands for none of Contact's.
 */
export function personContactFieldOf(accountFieldApiName: string): string | undefined {
  if (/__pc$/i.test(accountFieldApiName)) return accountFieldApiName.replace(/__pc$/i, '__c');
  const standard = /^Person([A-Z]\w*)$/.exec(accountFieldApiName);
  if (standard === null || /__/.test(accountFieldApiName)) return undefined;
  return standard[1];
}

/**
 * Whether Account's fields hold any that stands for one of Contact's: an org
 * with person accounts, whose Contact fields' classification is to be read.
 */
export function holdsPersonAccountFields(account: ObjectFieldDefinitions): boolean {
  for (const facts of account.fields.values()) {
    if (personContactFieldOf(facts.name) !== undefined) return true;
  }
  return false;
}

/** One field the org's classification designates as personal. */
export interface ClassifiedField {
  /** The field's API name, as the org writes it. */
  name: string;
  classification: OrgFieldClassification;
}

/**
 * The fields of an object the org's classification designates as personal,
 * by API name in lower case.
 *
 * A person account's field of Account takes the classification of the
 * Contact field it stands for, as the org answers it on Contact; one the
 * org classified on Account itself keeps its own groups too.
 *
 * @param objectApiName - The object the definitions are of.
 * @param definitions - What `FieldDefinition` says of its fields.
 * @param contact - What it says of Contact's, for a person account's fields
 *   of Account; without it, they keep what Account says of them alone.
 */
export function classifiedFieldsOf(
  objectApiName: string,
  definitions: ObjectFieldDefinitions,
  contact?: ObjectFieldDefinitions,
): Map<string, ClassifiedField> {
  const classified = new Map<string, ClassifiedField>();
  const isAccount = objectApiName.toLowerCase() === 'account';
  for (const [key, own] of definitions.fields) {
    let facts: Pick<FieldDefinitionFacts, 'complianceGroups' | 'securityClassification'> = own;
    const counterpart = isAccount ? personContactFieldOf(own.name) : undefined;
    const theirs =
      counterpart !== undefined ? contact?.fields.get(counterpart.toLowerCase()) : undefined;
    if (theirs !== undefined) {
      const groups = [...own.complianceGroups];
      for (const group of theirs.complianceGroups) {
        if (!groups.some((g) => g.toLowerCase() === group.toLowerCase())) groups.push(group);
      }
      const level = theirs.securityClassification ?? own.securityClassification;
      facts = {
        complianceGroups: groups,
        ...(level !== undefined ? { securityClassification: level } : {}),
      };
    }
    const classification = orgClassificationOf(facts);
    if (classification !== undefined) classified.set(key, { name: own.name, classification });
  }
  return classified;
}

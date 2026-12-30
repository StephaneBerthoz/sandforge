import type { ForgeClassificationResult, OrgFieldClassification } from '@sandforge/shared';
import { orgClassificationLabel } from '@sandforge/shared';

import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { PIIDetector, personalFieldsByApiName } from '../../core/precheck/PIIDetector.js';
import type { ClassifiedField } from '../../core/precheck/fieldClassification.js';
import type { OrgClassificationRead } from '../../core/precheck/readOrgClassification.js';
import { unreadGoesAsReadWords } from '../../core/precheck/unreadClassification.js';
import { isCheckbox, personalCheckboxesOf } from '../dataops/personalCheckboxes.js';
import { hiddenClassifiedFields, holdsValue } from '../dataops/personalDataFields.js';
import type { ObjectDescribe } from './GraphDiscoveryService.js';
import { CONCURRENT_DESCRIBE_LIMIT } from './orgConcurrency.js';

/** Built once, for the checkboxes the org classifies. */
let detector: PIIDetector | undefined;

/** What the read of a graph's classification needs of the source org. */
export interface ForgeClassificationDeps {
  /** The object's describe, as discovery reads it (cached by the session). */
  describeObject: (
    orgId: string,
    objectApiName: string,
    signal?: AbortSignal,
  ) => Promise<Pick<ObjectDescribe, 'fields'>>;
  /** How the org classifies the fields of some objects (`readOrgClassification`). */
  readFieldClassification: (
    orgId: string,
    objectApiNames: readonly string[],
    signal?: AbortSignal,
  ) => Promise<OrgClassificationRead>;
}

/**
 * Objects one read of the classification takes: three statements of
 * `readFieldDefinitions`, ten objects each. A clone of the whole org may read
 * hundreds, and the reads of {@link CONCURRENT_DESCRIBE_LIMIT} such groups go
 * at once.
 */
export const CLASSIFICATION_OBJECTS_PER_READ = 30;

/**
 * How the source org classifies the fields of the objects of a run, as Review
 * and a run that anonymizes take them: per object, the fields its
 * classification designates as personal that the run writes — a field that
 * holds a value, and that an insert can set. A formula or a lookup holds no
 * one's data a copy could anonymize; a checkbox or a time may, and is named
 * apart (`copied`) with why the run copies it: the mode `everything` alone
 * unticks a checkbox (`forgeClassificationInMode`), no run what the person
 * chose, an opt-out or a consent, and no method replaces a time. A checkbox the detector names by its API name is
 * unticked in either mode, and is with the others.
 *
 * A read the org refuses, or an object whose describe fails, is said per
 * object, and the others are read all the same.
 *
 * @param deps - The source org's reads.
 * @param sourceOrgId - The source org.
 * @param objectApiNames - The objects the run writes.
 * @param signal - Stops the reads still to start.
 */
export async function readForgeClassification(
  deps: ForgeClassificationDeps,
  sourceOrgId: string,
  objectApiNames: readonly string[],
  signal?: AbortSignal,
): Promise<ForgeClassificationResult> {
  const objects = [...new Set(objectApiNames)];
  const groups: string[][] = [];
  for (let at = 0; at < objects.length; at += CLASSIFICATION_OBJECTS_PER_READ) {
    groups.push(objects.slice(at, at + CLASSIFICATION_OBJECTS_PER_READ));
  }
  const result: ForgeClassificationResult = { objects: [], requests: 0, refused: [] };
  for (let at = 0; at < groups.length && !signal?.aborted; at += CONCURRENT_DESCRIBE_LIMIT) {
    const reads = await Promise.all(
      groups
        .slice(at, at + CONCURRENT_DESCRIBE_LIMIT)
        .map((group) => readGroup(deps, sourceOrgId, group, signal)),
    );
    for (const read of reads) {
      result.objects.push(...read.objects);
      result.refused.push(...read.refused);
      result.requests += read.requests;
      if (read.hidden) (result.hidden ??= []).push(...read.hidden);
      if (read.copied) (result.copied ??= []).push(...read.copied);
    }
  }
  return result;
}

/** One group of objects: their classification, kept to the fields a run writes. */
async function readGroup(
  deps: ForgeClassificationDeps,
  sourceOrgId: string,
  objects: readonly string[],
  signal?: AbortSignal,
): Promise<ForgeClassificationResult> {
  const read = await deps.readFieldClassification(sourceOrgId, objects, signal);
  const result: ForgeClassificationResult = { objects: [], requests: read.requests, refused: [] };
  for (const objectApiName of objects) {
    const classification = read.objects.get(objectApiName);
    if (classification === undefined || classification.refused !== undefined) {
      result.refused.push({
        objectApiName,
        message: classification?.refused ?? 'The org did not answer for this object.',
      });
    }
    // Refused, Account still says which of its own fields it classifies.
    if (classification === undefined || classification.fields.size === 0) continue;
    let describe: Pick<ObjectDescribe, 'fields'>;
    try {
      describe = await deps.describeObject(sourceOrgId, objectApiName, signal);
    } catch (err: unknown) {
      if (classification.refused === undefined) {
        result.refused.push({ objectApiName, message: extractErrorMessage(err) });
      }
      continue;
    }
    const fields: Record<string, OrgFieldClassification> = {};
    for (const field of describe.fields) {
      const classified = classification.fields.get(field.name.toLowerCase());
      if (classified === undefined || field.createable === false) continue;
      const kind = copiedAs(field, classified, describe.fields);
      if (holdsValue(field) || kind === 'unticked') {
        fields[field.name] = classified.classification;
      } else if (kind !== undefined) {
        (result.copied ??= []).push({
          objectApiName,
          fieldApiName: field.name,
          classification: classified.classification,
          kind,
        });
      }
    }
    if (Object.keys(fields).length > 0) result.objects.push({ objectApiName, fields });
    // What the user the source is read as cannot see is never read, so never
    // copied: named, rather than left out with nothing said.
    for (const hidden of hiddenClassifiedFields(describe.fields, classification.fields)) {
      (result.hidden ??= []).push({
        objectApiName,
        fieldApiName: hidden.fieldApiName,
        classification: hidden.orgClassification,
      });
    }
  }
  return result;
}

/**
 * Why a run copies a checkbox or a time the org classifies, or `unticked` for
 * a checkbox it anonymizes in either mode, as discovery names it.
 *
 * @param fields - The object's fields, which the checkbox is read beside.
 */
function copiedAs(
  field: Pick<ObjectDescribe['fields'][number], 'name' | 'type' | 'label'>,
  classified: ClassifiedField,
  fields: ObjectDescribe['fields'],
): 'unticked' | 'checkbox' | 'optOut' | 'time' | undefined {
  if (field.type === 'time') return 'time';
  if (!isCheckbox(field)) return undefined;
  const byOrg = new Map([[field.name.toLowerCase(), classified]]);
  const [checkbox] = personalCheckboxesOf('unknown', [field], byOrg);
  if (checkbox?.optOut) return 'optOut';
  detector ??= new PIIDetector();
  return personalFieldsByApiName(detector, fields).includes(field.name) ? 'unticked' : 'checkbox';
}

/** What a line says of a field the org classifies and the run copies, by why it does. */
const COPIED_WORDS: Readonly<Record<'checkbox' | 'optOut' | 'time', string>> = {
  checkbox: 'the mode everything unticks it.',
  optOut: 'it says what the person chose, and unticked would say they chose otherwise.',
  time: 'no method replaces a time.',
};

/**
 * What a run that anonymizes says of the read of the classification, as the
 * command line prints it: the fields the org classifies, by object, with
 * their groups and level, the requests the read sent, and each refusal.
 * Names and the org's own classification only: no value is read.
 *
 * @param leftOut - Per object, the fields the run leaves out of its rows.
 */
export function forgeClassificationLines(
  read: ForgeClassificationResult,
  leftOut: Readonly<Record<string, readonly string[]>> = {},
): string[] {
  const fields = read.objects.reduce((sum, o) => sum + Object.keys(o.fields).length, 0);
  const lines = [
    `classification: ${fields} field(s) the source org classifies as personal, anonymized ` +
      `as the detector's are (${read.requests} Tooling request(s))`,
  ];
  for (const object of read.objects) {
    for (const [field, classification] of Object.entries(object.fields)) {
      lines.push(`  ${object.objectApiName}.${field}: ${orgClassificationLabel(classification)}`);
    }
  }
  if (read.refused.length > 0) lines.push(`  ${unreadGoesAsReadWords(read.refused)}`);
  for (const hidden of read.hidden ?? []) {
    lines.push(hiddenClassifiedLine(hidden));
  }
  for (const { objectApiName, fieldApiName, classification, kind } of read.copied ?? []) {
    const name = fieldApiName.toLowerCase();
    if (leftOut[objectApiName]?.some((field) => field.toLowerCase() === name)) continue;
    lines.push(
      `  ${objectApiName}.${fieldApiName}: ${orgClassificationLabel(classification)} — ` +
        `classified by the org, copied as the source holds it: ${COPIED_WORDS[kind]}`,
    );
  }
  return lines;
}

/**
 * What a clone says of the objects it met only as it read its records, and
 * asked how the org classifies: nothing while there is nothing to say of them.
 */
export function classificationOfTheMetLines(
  objectApiNames: readonly string[],
  read: ForgeClassificationResult,
  leftOut: Readonly<Record<string, readonly string[]>> = {},
): string[] {
  const { hidden = [], copied = [], objects, refused } = read;
  if (objects.length + refused.length + hidden.length + copied.length === 0) return [];
  return [
    `met as the records were read, and asked about then: ${objectApiNames.join(', ')}`,
    ...forgeClassificationLines(read, leftOut),
  ];
}

/**
 * The line that names a field the org classifies and the user the source is
 * read as cannot see, and the way to have it read.
 */
export function hiddenClassifiedLine(hidden: {
  objectApiName: string;
  fieldApiName: string;
  classification: Pick<OrgFieldClassification, 'complianceGroups' | 'sensitivityLevel'>;
}): string {
  return (
    `  ${hidden.objectApiName}.${hidden.fieldApiName}: ` +
    `${orgClassificationLabel(hidden.classification)} — classified by the org, hidden from ` +
    'you: not read, not copied. Grant Read on the field (field-level security) to copy it ' +
    'anonymized.'
  );
}

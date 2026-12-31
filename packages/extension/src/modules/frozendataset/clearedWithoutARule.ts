/**
 * The fields a dataset holds empty because its rules file says nothing of
 * them, counted.
 *
 * A field without a rule is emptied but for the schema's words, and nothing
 * said which: the address every email was sent from went out empty once its
 * rule was taken out of the file, on five emails of five, its control passed,
 * and neither the end of the extraction nor the manifest named the field.
 */

import { personalFieldsFirst, type FrozenValuesNotKept } from '@sandforge/shared';
import { isValidSalesforceId18 } from '../../core/common/salesforceId.js';
import { resolveGenerator, type PseudonymRulesFile, type RuleSchemaField } from './rulesFile.js';
import type { ExtractedDataset, FrozenDataset } from './types.js';

/** Whether a field held something a dataset can lose: no box left unticked, which holds nothing. */
const holds = (value: unknown): boolean =>
  value !== null && value !== undefined && value !== '' && value !== false;

/**
 * The fields without a rule, as `Object.Field`, whose values the dataset holds
 * empty, with how many each: those a list cut short is to name come first, the
 * names, the addresses and the numbers of people (`personalFieldsFirst`). A
 * field kept without a rule but for some values is said apart
 * (`coverage.valuesNotKept`), and so is one whose keep was proposed and not
 * approved, which has a rule. A record's id is no value a rule could have
 * kept: every one the dataset has no record for goes.
 * Nor is a field no insert can set, by the source's describe, worth a rule: the
 * hour a record was created would be named of every object.
 */
export function clearedWithoutARule(
  extracted: Pick<ExtractedDataset, 'objects'>,
  frozen: Pick<FrozenDataset, 'objects'>,
  rules: PseudonymRulesFile,
  schema: ReadonlyMap<string, readonly RuleSchemaField[]>,
): FrozenValuesNotKept[] {
  const written = new Map(frozen.objects.map((of) => [of.objectApiName, of.records]));
  const cleared = new Map<string, number>();
  for (const { objectApiName, records } of extracted.objects) {
    // Left out for its files: the dataset holds no field of it, empty or not.
    const rows = new Map((written.get(objectApiName) ?? []).map((row) => [row.referenceId, row]));
    const setByTheOrg = new Set(
      (schema.get(objectApiName) ?? []).flatMap(({ name, createable }) =>
        createable === false ? [name] : [],
      ),
    );
    const counts = new Map<string, number>();
    for (const record of records) {
      const row = rows.get(record.referenceId);
      if (!row) continue;
      for (const [field, value] of Object.entries(record.fields)) {
        if (!holds(value) || holds(row.fields[field]) || !(field in row.fields)) continue;
        if (typeof value === 'string' && isValidSalesforceId18(value)) continue;
        counts.set(field, (counts.get(field) ?? 0) + 1);
      }
    }
    for (const [name, values] of counts) {
      const field = `${objectApiName}.${name}`;
      if (rules.rules[field] !== undefined || setByTheOrg.has(name)) continue;
      if (resolveGenerator(rules, objectApiName, name) === 'clear') cleared.set(field, values);
    }
  }
  return personalFieldsFirst([...cleared.keys()]).map((field) => ({
    field,
    values: cleared.get(field) ?? 0,
  }));
}

/**
 * What a manifest says of them, and of the texts the dataset holds without
 * their end: nothing when there is none.
 */
export function clearedCoverage(
  extracted: Pick<ExtractedDataset, 'objects'>,
  frozen: Pick<FrozenDataset, 'objects' | 'textsCut'>,
  rules: PseudonymRulesFile,
  schema: ReadonlyMap<string, readonly RuleSchemaField[]>,
): { clearedWithoutARule?: FrozenValuesNotKept[]; textsCut?: FrozenValuesNotKept[] } {
  const cleared = clearedWithoutARule(extracted, frozen, rules, schema);
  return {
    ...(cleared.length > 0 ? { clearedWithoutARule: cleared } : {}),
    ...(frozen.textsCut ? { textsCut: frozen.textsCut } : {}),
  };
}

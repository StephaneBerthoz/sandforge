import type { ToolingPage } from '../core/precheck/fieldDefinitions.js';

/** The fields every object of an org has, whatever a test describes of it. */
const EVERY_OBJECT_HAS = ['Id', 'CreatedDate', 'LastModifiedDate', 'SystemModstamp'] as const;

/** A row of `FieldDefinition` for a field no admin classified, as the org writes it. */
export function unclassifiedRow(objectApiName: string, fieldApiName: string) {
  return {
    EntityDefinition: { QualifiedApiName: objectApiName },
    QualifiedApiName: fieldApiName,
    ComplianceGroup: null,
    SecurityClassification: null,
    BusinessStatus: null,
    IsFieldHistoryTracked: false,
  };
}

/** The objects a statement on `FieldDefinition` names in its `IN` list or after `=`. */
function objectsNamed(soql: string): string[] {
  const named = /EntityDefinition\.QualifiedApiName (?:IN \(([^)]*)\)|= ('\w+'))/.exec(soql);
  return [...(named?.[1] ?? named?.[2] ?? '').matchAll(/'(\w+)'/g)].map(([, name]) => name);
}

/**
 * What the Tooling API of an org answers a statement of `FieldDefinition`: a
 * row for each field of the objects named, those of `classified` in `group`
 * and no other in a group or at a level. A search of the fields in a group
 * answers these alone. An org that answers no row did not say how it
 * classifies the fields; a statement on anything else finds nothing.
 *
 * @param classified - The fields the org classifies, by object.
 */
export function fieldsClassified(
  soql: string,
  classified: Readonly<Record<string, readonly string[]>>,
  group = 'PII',
): ToolingPage & { totalSize: number } {
  const objects = / FROM FieldDefinition /.test(soql) ? objectsNamed(soql) : [];
  const searched = /\b(\w+) != null/.exec(soql)?.[1];
  const records = objects.flatMap((object) => {
    const inGroup = (searched ?? 'ComplianceGroup') === 'ComplianceGroup';
    const held = (inGroup ? (classified[object] ?? []) : []).map((name) => ({
      ...unclassifiedRow(object, name),
      ComplianceGroup: group,
    }));
    return searched === undefined
      ? [...EVERY_OBJECT_HAS.map((name) => unclassifiedRow(object, name)), ...held]
      : held;
  });
  return { totalSize: records.length, done: true, records };
}

/** What an org that classifies no field answers: see {@link fieldsClassified}. */
export const noFieldClassified = (soql: string): ToolingPage & { totalSize: number } =>
  fieldsClassified(soql, {});

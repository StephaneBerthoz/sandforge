/**
 * The personal fields a clone that anonymizes everything was never told of:
 * those the mode names in an object's describe and the object's node did not.
 *
 * A clone went by the graph it was handed. One read in the mode `standard`
 * and served again to a clone in the mode `everything` names no account's
 * name and no long text: the clone copied them as the source holds them, and
 * its values, verified on the fields it anonymized alone, were found clean.
 * What someone unticked is not among them: the node named it, and they chose.
 */

import type { ForgeGraph, RunAnonymizationMode } from '@sandforge/shared';

import { personalFieldsByApiName, PIIDetector } from '../../core/precheck/PIIDetector.js';
import { redactText } from '../dataops/textRedaction.js';
import { fieldsAnonymizedOn, runAnonymization, type ShortTextField } from './ForgeAnonymizer.js';
import { knowsItsFields } from './GraphDiscoveryService.js';
import { personalFieldsWithKeys } from './uniquePersonalFields.js';

/** Per object, what its describe holds of personal fields its node did not name. */
export type FieldsNoNodeNamed = Readonly<Record<string, (described: unknown) => string[]>>;

/**
 * For each object whose node knew its fields, the personal fields of its
 * describe the node did not name, as a clone of today would add them
 * ({@link fieldsAnonymizedOn}). None in the mode `standard`, which anonymizes
 * what its graph names and says so.
 */
export function fieldsNoNodeNamed(
  graph: ForgeGraph,
  mode: RunAnonymizationMode | undefined,
  detector: Pick<PIIDetector, 'detectPII'> = new PIIDetector(),
): FieldsNoNodeNamed {
  if (mode !== 'everything') return {};
  // A run recorded by an earlier version may say nothing of its selection.
  const nodes = graph.nodes
    .filter(knowsItsFields)
    .map((node) => ({ ...node, anonymizeFields: node.anonymizeFields ?? [] }));
  const run = runAnonymization(
    true,
    { ...graph, nodes },
    {},
    (fields) => personalFieldsWithKeys((read) => personalFieldsByApiName(detector, read), fields),
    'everything',
  );
  if (!run) return {};
  return Object.fromEntries(
    nodes.map(({ objectApiName, anonymizeFields }) => {
      const selected = new Set(anonymizeFields);
      return [
        objectApiName,
        (described: unknown) =>
          fieldsAnonymizedOn(run, objectApiName, describedFields(described)).filter(
            (name) => !selected.has(name),
          ),
      ];
    }),
  );
}

/** The fields of a describe, those with a name. */
function describedFields(described: unknown): ShortTextField[] {
  const fields = (described as { fields?: unknown } | null)?.fields;
  if (!Array.isArray(fields)) return [];
  return fields.filter(
    (field: unknown): field is ShortTextField =>
      typeof (field as { name?: unknown } | null)?.name === 'string',
  );
}

/**
 * Whether a text no clone redacted holds something its redaction replaces, an
 * address or a number: copied as read, it is a value left.
 */
export function holdsWhatARedactionReplaces(text: string): boolean {
  return redactText(text, { digest: () => '0'.repeat(64) }) !== text;
}

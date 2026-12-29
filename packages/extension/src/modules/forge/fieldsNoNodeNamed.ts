/**
 * The personal fields a clone that anonymizes copied without anyone choosing
 * it: those its mode names in an object's describe and the object's node did
 * not, and those the node named and nobody left.
 *
 * A clone went by the graph it was handed. One read in the mode `standard`
 * and served again to a clone in the mode `everything` names no account's
 * name and no long text: the clone copied them as the source holds them, and
 * its values, verified on the fields it anonymized alone, were found clean.
 * What someone unticked is not among them: the node named it, and they chose.
 * A graph says so since 1.96.0 (`ForgeGraph.leftAsChosen`): before, a clone of
 * everything could be held to the template or the preset of a standard one,
 * and a graph taken again from another org named the fields of the first.
 *
 * Nor did anyone choose of a graph that names personal fields and selects
 * none: read for a run that did not anonymize, and taken again by one that
 * did, it had every field copied as the source holds it, in either mode.
 */

import type { ForgeGraph, ForgeGraphNode, RunAnonymizationMode } from '@sandforge/shared';

import { personalFieldsByApiName, PIIDetector } from '../../core/precheck/PIIDetector.js';
import { redactText } from '../dataops/textRedaction.js';
import {
  fieldsAnonymizedOn,
  fieldsNamedOn,
  runAnonymization,
  type ShortTextField,
} from './ForgeAnonymizer.js';
import { knowsItsFields } from './GraphDiscoveryService.js';
import { personalFieldsWithKeys } from './uniquePersonalFields.js';

/** Per object, what its describe holds of personal fields nobody was told of, or chose to leave. */
export type FieldsNoNodeNamed = Readonly<Record<string, (described: unknown) => string[]>>;

/**
 * Whether nobody chose what a run that anonymized left: its graph names
 * personal fields, and selects none of them on any object. The fields the
 * source org alone classifies do not count: Review adds them after those
 * discovery named, and selects them by itself.
 */
function nobodyChose(nodes: readonly ForgeGraphNode[]): boolean {
  return (
    nodes.some((node) => node.piiFields.length > node.anonymizeFields.length) &&
    nodes.every(({ piiFields, anonymizeFields, orgClassified }) => {
      const added = piiFields.slice(piiFields.length - anonymizeFields.length);
      return anonymizeFields.every(
        (field, at) => field === added[at] && orgClassified?.[field] !== undefined,
      );
    })
  );
}

/**
 * For each object whose node knew its fields, the personal fields of its
 * describe the node did not name, as a clone of today would add them
 * ({@link fieldsAnonymizedOn}): none in the mode `standard` of a graph read for
 * its run, which anonymizes what it names and says so. With them those the
 * node named and did not select, in either mode when the graph selected none on
 * any object ({@link nobodyChose}), and in the mode `everything` when it does
 * not say that someone left them.
 */
export function fieldsNoNodeNamed(
  graph: ForgeGraph,
  mode: RunAnonymizationMode | undefined,
  detector: Pick<PIIDetector, 'detectPII'> = new PIIDetector(),
): FieldsNoNodeNamed {
  // A run recorded by an earlier version may say nothing of its selection.
  const nodes = graph.nodes
    .filter(knowsItsFields)
    .map((node) => ({ ...node, anonymizeFields: node.anonymizeFields ?? [] }));
  const noneChosen = nobodyChose(nodes);
  const unsaid = graph.leftAsChosen !== true;
  if (mode !== 'everything' && !noneChosen && !unsaid) return {};
  const run = runAnonymization(
    true,
    { ...graph, nodes },
    {},
    (fields) => personalFieldsWithKeys((read) => personalFieldsByApiName(detector, read), fields),
    mode,
  );
  if (!run) return {};
  const leftByNobody = noneChosen || (unsaid && mode === 'everything');
  return Object.fromEntries(
    nodes.map((node) => {
      const { objectApiName, piiFields, anonymizeFields } = node;
      const selected = new Set(anonymizeFields);
      const shown = { [objectApiName]: new Set(fieldsNamedOn(node)) };
      return [
        objectApiName,
        (described: unknown) => {
          const fields = describedFields(described);
          const computed = new Set(
            fields.flatMap((f) => (f.createable === false && f.updateable === false ? f.name : [])),
          );
          const named = leftByNobody ? piiFields.filter((name) => !computed.has(name)) : [];
          const added = fieldsAnonymizedOn({ ...run, shown }, objectApiName, fields);
          return [...new Set([...named, ...added])].filter((name) => !selected.has(name));
        },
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

/**
 * Why there is no value to verify of a run that anonymized nothing. One asked
 * to anonymize reads as one that did until someone opens a copy: it says what
 * became of the request, and the way out.
 */
export function notAnonymizedMessage(asked: boolean): string {
  return asked
    ? 'This run did not anonymize, though Anonymize was on: no field was selected in the graph it ' +
        "started from, and its records hold the source's values as they are. Delete what it " +
        'created and clone again: a new clone selects the personal fields it finds.'
    : "This run did not anonymize: its records hold the source's values as they are, and " +
        'there is no masking to verify. Verify what this run wrote reads its records; a run ' +
        'with Anonymize on in Review gives copies whose values can be verified.';
}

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
 *
 * The panel reads the graph its history keeps. The command line has the
 * summary the run printed, which keeps none and names its fields object by
 * object: {@link graphOfSummary} makes of it the graph this module reads, so
 * that both answer alike of the same clone. Read for what it anonymized
 * alone, the summary of such a clone named the account's name under
 * `personalFieldsCopied` and its values were found clean.
 */

import {
  forgeFieldsChosen,
  type ForgeGraph,
  type ForgeGraphNode,
  type RunAnonymizationMode,
} from '@sandforge/shared';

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

/** What a run's summary names of its personal fields, object by object. */
export interface FieldsOfSummary {
  /** Those its graph selected (`anonymizedFields`). */
  anonymized: Readonly<Record<string, readonly string[]>>;
  /**
   * Those it recognized and copied as the source holds them
   * (`personalFieldsCopied`): absent from a summary printed before it said so.
   */
  copied?: Readonly<Record<string, readonly string[]>>;
  /**
   * The objects of its records. Absent when the summary does not say what
   * the run anonymized as it wrote: of an object it names no field of, there
   * is then nothing to tell.
   */
  objects?: readonly string[];
  /** Set on a run that left what it copied because someone chose it (`ForgeGraph.leftAsChosen`). */
  leftAsChosen?: true;
}

/**
 * The graph a run's summary stands for, as far as {@link fieldsNoNodeNamed}
 * reads one: a node for each object the summary names a field of, which names
 * the fields the run anonymized and those it copied, and selects the first;
 * and a node that knows its object and names none for each other object of its
 * records, which the run recognized nothing of.
 *
 * In the mode `standard`, a summary counts among the fields copied those the
 * mode `everything` alone replaces. Of a run that anonymized nothing at all,
 * which nobody chose, they are therefore left out, and an object's fields are
 * those the mode names in its describe. Of one that anonymized some, a summary
 * that does not say what it copied leaves unknown whether someone chose the
 * rest: they are taken for chosen, as every run of that mode that says it is.
 */
export function graphOfSummary(
  { anonymized, copied, objects = [], leftAsChosen }: FieldsOfSummary,
  mode: RunAnonymizationMode,
): ForgeGraph {
  const none = Object.values(anonymized).every((fields) => fields.length === 0);
  const byTheirMode = mode === 'standard' && none;
  const chosen = leftAsChosen === true || (mode === 'standard' && !none && copied === undefined);
  const named = new Set([...Object.keys(anonymized), ...Object.keys(copied ?? {}), ...objects]);
  const nodes = [...named].map((objectApiName): ForgeGraphNode => {
    const anonymizeFields = [...(anonymized[objectApiName] ?? [])];
    const left = byTheirMode ? [] : (copied?.[objectApiName] ?? []);
    return {
      objectApiName,
      recordCount: 0,
      // A describe was read of it: a node with no field is one that was not.
      fieldCount: 1,
      status: 'done',
      progress: 100,
      included: true,
      piiFields: [...new Set([...anonymizeFields, ...left])],
      anonymizeFields,
      level: 0,
      successCount: 0,
      failureCount: 0,
      errors: [],
      createableFieldCount: 0,
      estimatedSizeMB: 0,
      estimatedApiCalls: 0,
      batchStrategy: 'auto',
    };
  });
  return {
    nodes,
    edges: [],
    totalRecords: 0,
    estimatedSizeMB: 0,
    estimatedDurationSeconds: 0,
    ...(chosen ? { leftAsChosen: true } : {}),
  };
}

/**
 * Whether nobody chose what a run that anonymized left: its graph names
 * personal fields, and selects on no object one that SandForge recognizes
 * ({@link forgeFieldsChosen}).
 */
function nobodyChose(nodes: readonly ForgeGraphNode[]): boolean {
  return (
    nodes.some((node) => node.piiFields.length > node.anonymizeFields.length) &&
    !forgeFieldsChosen(nodes)
  );
}

/**
 * For each object whose node knew its fields, the personal fields of its
 * describe the node did not name, as a clone of today would add them
 * ({@link fieldsAnonymizedOn}): none in the mode `standard` of a graph read for
 * its run, which anonymizes what it names and says so. With them those the
 * node named and did not select, of a graph that does not say that someone left
 * them: in the mode `everything`, and in either when it selected none on any
 * object ({@link nobodyChose}).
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
  const unsaid = graph.leftAsChosen !== true;
  if (mode !== 'everything' && !unsaid) return {};
  const run = runAnonymization(
    true,
    { ...graph, nodes },
    {},
    (fields) => personalFieldsWithKeys((read) => personalFieldsByApiName(detector, read), fields),
    mode,
  );
  if (!run) return {};
  const leftByNobody = unsaid && (mode === 'everything' || nobodyChose(nodes));
  return Object.fromEntries(
    nodes.map((node) => {
      const { objectApiName, piiFields, anonymizeFields } = node;
      const selected = new Set(anonymizeFields);
      const shown = { [objectApiName]: new Set(fieldsNamedOn(node)) };
      return [
        objectApiName,
        (described: unknown) => {
          const fields = describedFields(described);
          // Computed by the org, no run writes it; a lookup, named for its name
          // alone, holds the id of the copy.
          const notWritten = new Set(
            fields.flatMap((f) =>
              (f.createable === false && f.updateable === false) || f.type === 'reference'
                ? f.name
                : [],
            ),
          );
          const named = leftByNobody ? piiFields : [];
          const added = fieldsAnonymizedOn({ ...run, shown }, objectApiName, fields);
          return [...new Set([...named, ...added])].filter(
            (name) => !selected.has(name) && !notWritten.has(name),
          );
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
  return redactText(text, { digest: () => '0'.repeat(64), machines: true }) !== text;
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

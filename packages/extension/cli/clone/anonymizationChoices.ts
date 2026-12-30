/**
 * How the file a clone reads its choices from has it anonymize: the method of
 * each category, `--config`'s as `--template`'s, and the personal fields
 * `--config` leaves as they are. The panel writes both for a clone of the
 * whole org it copies as a line, whose template it has none of.
 */

import { forgeTemplateNamesNone, withForgeClassification } from '@sandforge/shared';
import type { ForgeClassificationResult, ForgeGraph } from '@sandforge/shared';
import type { CliArgs } from './args.js';

/** What of a clone's options says how it anonymizes, whichever file gave it. */
export type AnonymizationArgs = Pick<CliArgs, 'anonymizationRules' | 'fieldsAsRead'>;

/** The same, as the setup of a run holds it: what a run taken up again must still be asked. */
export function anonymizationAsked(args: AnonymizationArgs): AnonymizationArgs {
  const { anonymizationRules, fieldsAsRead } = args;
  return { anonymizationRules, ...(fieldsAsRead ? { fieldsAsRead } : {}) };
}

/**
 * The options of a clone whose template lists no field SandForge recognizes
 * on the objects `discovered`: the lists set aside, as those of a template
 * that names none are when the line is read. An earlier version saved such a
 * template from a run that had selected no field but those the org
 * classifies: held to it, a clone copied the names, emails and phone numbers
 * of its objects as they are.
 *
 * @param discovered - The graph before the org's classification is read.
 */
export function withListsOfNoneSetAside(
  args: CliArgs,
  discovered: Pick<ForgeGraph, 'nodes'>,
): CliArgs {
  const { anonymizeFields: fields, anonymizeFieldsOf: template } = args;
  if (!fields || template === undefined) return args;
  if (!forgeTemplateNamesNone(fields, discovered.nodes)) return args;
  return {
    ...args,
    anonymizeFields: undefined,
    fieldsSetAside: { template, fields, namesNone: true, askedBy: [] },
  };
}

/**
 * The graph with the fields the source org classifies as personal, but those
 * the file leaves as they are; `read` is undefined where the org's
 * classification was not read.
 */
export function classifiedAsAsked(
  graph: ForgeGraph,
  read: ForgeClassificationResult | undefined,
  { fieldsAsRead }: Pick<CliArgs, 'fieldsAsRead'>,
): ForgeGraph {
  return withFieldsAsRead(read ? withForgeClassification(graph, read, true) : graph, fieldsAsRead);
}

/**
 * The graph with the fields the file leaves as they are taken out of what
 * each object anonymizes, whatever case they are typed in. Read once the
 * graph names every personal field, those the source org classifies among
 * them: one found personal since the file was written is anonymized.
 */
export function withFieldsAsRead(
  graph: ForgeGraph,
  fieldsAsRead: CliArgs['fieldsAsRead'],
): ForgeGraph {
  if (!fieldsAsRead) return graph;
  const left = new Map(
    Object.entries(fieldsAsRead).map(([object, fields]) => [
      object.toLowerCase(),
      new Set(fields.map((field) => field.toLowerCase())),
    ]),
  );
  return {
    ...graph,
    nodes: graph.nodes.map((node) => {
      const asRead = left.get(node.objectApiName.toLowerCase());
      if (!asRead) return node;
      return {
        ...node,
        anonymizeFields: node.anonymizeFields.filter((name) => !asRead.has(name.toLowerCase())),
      };
    }),
  };
}

/** What the file says of the anonymization, a line each, among the choices the clone prints first. */
export function anonymizationChoicesLines(args: AnonymizationArgs): string[] {
  const methods = Object.entries(args.anonymizationRules);
  const asRead = Object.entries(args.fieldsAsRead ?? {}).flatMap(([object, fields]) =>
    fields.map((field) => `${object}.${field}`),
  );
  return [
    ...(methods.length > 0
      ? [`  methods: ${methods.map(([category, method]) => `${category} ${method}`).join(', ')}`]
      : []),
    ...(asRead.length > 0 ? [`  personal fields copied as they are: ${asRead.join(', ')}`] : []),
  ];
}

/** The same under `choices` of `--json`; nothing where the file says neither. */
export function anonymizationChoicesJson(args: AnonymizationArgs): {
  anonymization?: {
    rules?: CliArgs['anonymizationRules'];
    fieldsAsRead?: Record<string, string[]>;
  };
} {
  const rules = Object.keys(args.anonymizationRules).length > 0;
  if (!rules && !args.fieldsAsRead) return {};
  return {
    anonymization: {
      ...(rules ? { rules: args.anonymizationRules } : {}),
      ...(args.fieldsAsRead ? { fieldsAsRead: args.fieldsAsRead } : {}),
    },
  };
}

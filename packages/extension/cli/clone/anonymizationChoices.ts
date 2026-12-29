/**
 * How the file a clone reads its choices from has it anonymize: the method of
 * each category, `--config`'s as `--template`'s, and the personal fields
 * `--config` leaves as they are. The panel writes both for a clone of the
 * whole org it copies as a line, whose template it has none of.
 */

import type { ForgeGraph } from '@sandforge/shared';
import type { CliArgs } from './args.js';

type AnonymizationArgs = Pick<CliArgs, 'choicesFrom' | 'anonymizationRules' | 'fieldsAsRead'>;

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

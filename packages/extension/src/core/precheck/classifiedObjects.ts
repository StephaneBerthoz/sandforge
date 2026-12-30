import { sanitizeSoqlObjectName } from '@sandforge/shared';
import * as z from 'zod';

import { extractErrorMessage } from '../common/extractErrorMessage.js';
import { MAX_STATEMENT_URI_CHARS, uriLength } from '../common/wideRead.js';
import { classOfOrgClassification } from './fieldClassification.js';
import type { ToolingRead } from './fieldDefinitions.js';

/**
 * Which objects of an org hold at least one field the org classifies as
 * personal, by the rule of `fieldClassification.ts`: what a masking of every
 * personal field takes beside the objects the templates that ship mask.
 *
 * `FieldDefinition` refuses a statement with no filter on the object ("a
 * filter on a reified column is required [EntityDefinitionId,DurableId]"), and
 * a disjunction. Asked live of a scratch org, `EntityDefinition.QualifiedApiName
 * IN (…) AND ComplianceGroup != null` was answered with the classified fields
 * of the objects named alone. So the objects are named in `IN` lists, and the
 * compliance groups and the sensitivity levels are each a statement of their
 * own: a field in no group but with a sensitive level counts too.
 */

/**
 * Objects one statement of the search names, at most. Its rows are the
 * classified fields only, a handful an object, so the bound is the URI budget
 * rather than the page: two hundred names of some thirty characters fill half
 * of it, and an org of six hundred objects people work with is searched in
 * three groups.
 */
export const CLASSIFIED_SEARCH_OBJECTS_PER_STATEMENT = 200;

/** The two columns whose value designates a field: each searched in a statement of its own. */
type ClassifiedColumn = 'ComplianceGroup' | 'SecurityClassification';

/** The statement that asks for the fields of some objects with a value in `column`. */
export function classifiedFieldsStatement(
  objectApiNames: readonly string[],
  column: ClassifiedColumn,
): string {
  const names = objectApiNames.map((name) => `'${sanitizeSoqlObjectName(name)}'`).join(', ');
  return (
    'SELECT EntityDefinition.QualifiedApiName, QualifiedApiName, ComplianceGroup, ' +
    'SecurityClassification FROM FieldDefinition WHERE EntityDefinition.QualifiedApiName ' +
    `IN (${names}) AND ${column} != null`
  );
}

const rowSchema = z
  .object({
    EntityDefinition: z.object({ QualifiedApiName: z.string() }).loose(),
    ComplianceGroup: z.string().nullish(),
    SecurityClassification: z.string().nullish(),
  })
  .loose();

/** The objects in groups a statement each, within the bound and the URI budget. */
function searchGroups(objectApiNames: readonly string[]): string[][] {
  const groups: string[][] = [];
  let group: string[] = [];
  for (const name of objectApiNames) {
    const next = [...group, name];
    const full =
      group.length >= CLASSIFIED_SEARCH_OBJECTS_PER_STATEMENT ||
      uriLength(classifiedFieldsStatement(next, 'SecurityClassification')) >
        MAX_STATEMENT_URI_CHARS;
    if (group.length > 0 && full) {
      groups.push(group);
      group = [name];
    } else {
      group = next;
    }
  }
  if (group.length > 0) groups.push(group);
  return groups;
}

/** The objects one search found, and what it cost. */
export interface ClassifiedObjectsSearch {
  /** The objects with at least one field the org classifies as personal, in the order given. */
  objects: string[];
  /** Tooling requests sent, pages included. */
  requests: number;
  /** What the org answered each statement it refused: those objects stand unsearched. */
  refused: string[];
}

/**
 * Search the objects given for those the org classifies a field of: two
 * statements a group of objects, one on the compliance groups and one on the
 * sensitivity levels, their pages followed when the caller can. A statement
 * the org refuses is said, and the search goes on with the others.
 *
 * @param read - The org's Tooling reads.
 * @param objectApiNames - The objects to search: those a run may write.
 */
export async function readClassifiedObjects(
  read: ToolingRead,
  objectApiNames: readonly string[],
): Promise<ClassifiedObjectsSearch> {
  const asked = [...new Set(objectApiNames)];
  const byName = new Map(asked.map((name) => [name.toLowerCase(), name]));
  const found = new Set<string>();
  const refused: string[] = [];
  let requests = 0;
  for (const group of searchGroups(asked)) {
    for (const column of ['ComplianceGroup', 'SecurityClassification'] as const) {
      try {
        requests++;
        let page = await read.query(classifiedFieldsStatement(group, column));
        const rows: unknown[] = [...page.records];
        while (!page.done) {
          if (page.nextRecordsUrl === undefined || read.more === undefined) {
            throw new Error('FieldDefinition answered more than one page');
          }
          requests++;
          page = await read.more(page.nextRecordsUrl);
          rows.push(...page.records);
        }
        for (const raw of rows) {
          const row = rowSchema.safeParse(raw);
          if (!row.success) continue;
          const owner = byName.get(row.data.EntityDefinition.QualifiedApiName.toLowerCase());
          if (owner === undefined) continue;
          const designated = classOfOrgClassification({
            complianceGroups: (row.data.ComplianceGroup ?? '')
              .split(';')
              .map((g) => g.trim())
              .filter((g) => g !== ''),
            ...(row.data.SecurityClassification
              ? { securityClassification: row.data.SecurityClassification }
              : {}),
          });
          if (designated !== undefined) found.add(owner);
        }
      } catch (err: unknown) {
        const message = extractErrorMessage(err);
        if (!refused.includes(message)) refused.push(message);
      }
    }
  }
  return { objects: asked.filter((name) => found.has(name)), requests, refused };
}

const globalSchema = z
  .object({
    sobjects: z.array(
      z
        .object({
          name: z.string(),
          queryable: z.boolean().optional(),
          updateable: z.boolean().optional(),
          layoutable: z.boolean().optional(),
        })
        .loose(),
    ),
  })
  .loose();

/**
 * The objects of an org a masking can write and a person works with, from its
 * global describe: queryable, updateable and given a page layout. That leaves
 * out what the org keeps for itself behind a record — its history, its
 * sharing rows, its feed — and what no run may update.
 *
 * @param global - The org's answer to its global describe.
 * @param besides - Objects taken without a page layout too, in lower case.
 */
export function writableObjectsOf(
  global: unknown,
  besides: ReadonlySet<string> = new Set(),
): string[] {
  return globalSchema
    .parse(global)
    .sobjects.filter(
      (o) =>
        o.queryable === true &&
        o.updateable === true &&
        (o.layoutable === true || besides.has(o.name.toLowerCase())),
    )
    .map((o) => o.name);
}

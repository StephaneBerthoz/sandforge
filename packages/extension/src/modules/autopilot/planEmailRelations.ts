/**
 * The relations of emails a run of a plan leaves out for want of an address,
 * told before it runs, as the preview of a Seed copy tells them
 * (`cloneEmailRelations.ts`): the plan and its dry run counted each among the
 * records to write, where the run writes none.
 */

import type {
  ApiName,
  AutopilotAnonymizationRule,
  AutopilotGraph,
  ExecutionPlan,
} from '@sandforge/shared';
import {
  EMAIL_RELATION,
  RECIPIENTS,
  emailRelationUntied,
} from '../../core/common/emailRelations.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import {
  EMAIL_MESSAGE,
  leftToThePlatformNote,
  notSentByACopy,
  rowsNotThePlatforms,
} from '../../core/common/platformRecords.js';
import type { TargetFieldTaken } from '../seed/cloneFields.js';
import { emailListsLeftOut, relationsOfLists } from '../seed/cloneEmailRelations.js';
import { planRowsOf, type PlanSource } from './planRows.js';
import type { SchemaScanResult } from './SchemaScanner.js';

/** What the relations are counted through. */
export interface EmailRelationsReads {
  source: PlanSource;
  /** The target's fields of an object, as the user the run writes as sees them. */
  targetFields: (objectApiName: string) => Promise<readonly TargetFieldTaken[]>;
}

/** The plan under review, what it copies and how it is anonymized. */
export interface PlanEmailRelations {
  plan: Pick<ExecutionPlan, 'waves'>;
  scan: Pick<
    SchemaScanResult,
    'objectDescribes' | 'recordCounts' | 'parentIds' | 'scope' | 'relationsLeftOut'
  >;
  rules: ReadonlyArray<
    Pick<AutopilotAnonymizationRule, 'objectApiName' | 'fieldApiName' | 'method'>
  >;
}

/** The relations a run leaves out for want of an address, and what counting them took. */
export interface RelationsWithoutAddress {
  count: number;
  /** The requests sent to the source for it. */
  requests: number;
  /** The lists of addresses the emails go in without: what a fit tells its rows by. */
  lists: readonly string[];
  /** Why they could not be counted: all are then among the records to write. */
  unread?: string;
}

/** Whether a relation, as read, is one a run leaves out for want of an address of `lists`. */
export function relationLeftOut(
  lists: readonly string[],
  row: Readonly<Record<string, unknown>>,
): boolean {
  return (
    notSentByACopy(EMAIL_RELATION, row) === undefined &&
    lists.some((list) => list === row['RelationType'])
  );
}

/**
 * Count, of the relations a plan copies, those of an address their email goes
 * in without: its list hidden from the user who reads the source, closed to
 * the one who writes the target, or emptied by the anonymization. An address
 * missing on one email alone is known once that email is in. A fit counted
 * those of the records it kept, which are asked no second time.
 */
export async function relationsWithoutAddress(
  { source, targetFields }: EmailRelationsReads,
  { plan, scan, rules }: PlanEmailRelations,
): Promise<RelationsWithoutAddress> {
  const none = { count: 0, requests: 0, lists: [] };
  const relation = EMAIL_RELATION as ApiName;
  const planned = new Set<string>(plan.waves.flatMap(({ objects }) => objects));
  const copies = (name: string): boolean =>
    planned.has(name) && (scan.recordCounts.get(name as ApiName) ?? 0) > 0;
  if (!copies(EMAIL_RELATION) || !copies(EMAIL_MESSAGE)) return none;
  // One that names nobody, or whose name the source hides, is Salesforce's to write.
  const listed = new Set(scan.objectDescribes.get(relation)?.fields.map(({ name }) => name));
  if (!listed.has('RelationId') || !listed.has('RelationType')) return none;
  const rows = planRowsOf(source, scan);
  let lists: readonly string[] = [];
  try {
    const emails = scan.objectDescribes.get(EMAIL_MESSAGE as ApiName)?.fields ?? [];
    const closed = new Set(emailListsLeftOut(emails, await targetFields(EMAIL_MESSAGE)));
    for (const { objectApiName, fieldApiName, method } of rules) {
      if (objectApiName === EMAIL_MESSAGE && method === 'nullify') closed.add(fieldApiName);
    }
    lists = RECIPIENTS.filter((list) => closed.has(list));
    if (lists.length === 0) return none;
    if (scan.relationsLeftOut !== undefined) {
      return { count: scan.relationsLeftOut, requests: 0, lists };
    }
    const whole =
      !scan.parentIds.has(relation) &&
      !scan.scope.cutShort?.some(({ objectApiName }) => objectApiName === EMAIL_RELATION);
    if (whole) {
      const where = [...rowsNotThePlatforms(EMAIL_RELATION), relationsOfLists(lists)];
      const count = await rows.countWhere(
        EMAIL_RELATION,
        where.map((condition) => `(${condition})`).join(' AND '),
      );
      return { count, requests: rows.requests(), lists };
    }
    const copied = await rows.rowsOf(EMAIL_RELATION, ['RelationId', 'RelationType']);
    const count = copied.filter((row) => relationLeftOut(lists, row)).length;
    return { count, requests: rows.requests(), lists };
  } catch (err: unknown) {
    return { count: 0, requests: rows.requests(), lists, unread: extractErrorMessage(err) };
  }
}

/**
 * A plan and its graph as they are said: `count` relations of emails left out,
 * those the run reads and does not write. The run keeps its own.
 */
export function withoutRelations<
  P extends Pick<ExecutionPlan, 'totalRecords'>,
  G extends Pick<AutopilotGraph, 'nodes' | 'stats'>,
>({ plan, graph }: { plan: P; graph: G }, count: number): { plan: P; graph: G } {
  if (count === 0) return { plan, graph };
  return {
    plan: { ...plan, totalRecords: plan.totalRecords - count },
    graph: {
      ...graph,
      nodes: graph.nodes.map((node) =>
        node.objectApiName === EMAIL_RELATION
          ? { ...node, recordCount: node.recordCount - count }
          : node,
      ),
      stats: { ...graph.stats, totalRecords: graph.stats.totalRecords - count },
    },
  };
}

/** What a command line says of them under the records of its plan: nothing when there are none. */
export function relationsLeftOutLines({
  count,
  unread,
}: Pick<RelationsWithoutAddress, 'count' | 'unread'>): string[] {
  if (unread !== undefined) {
    return [
      `  the email relations that go in with no address could not be counted (${unread}): they ` +
        'are among the records above, and the run writes none of them',
    ];
  }
  return count > 0 ? [`  ${leftToThePlatformNote(count, emailRelationUntied('address'))}`] : [];
}

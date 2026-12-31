/**
 * The relations of emails a run of a plan leaves out, told before it runs as
 * the preview of a Seed copy tells them (`cloneEmailRelations.ts`): those for
 * want of an address, and those of a contact, a lead or a user neither the
 * plan nor the target holds. The plan and its dry run counted each among the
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
  EMAIL_RELATION_UNTIED,
  RECIPIENTS,
  TIED_TO,
  emailRelationUntied,
  mayBeUntiedLine,
  untiedRelations,
} from '../../core/common/emailRelations.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import {
  ACCOUNT,
  CONTACT,
  EMAIL_MESSAGE,
  LEAD,
  leftToThePlatformNote,
  notSentByACopy,
  rowsNotThePlatforms,
  type SoqlQuery,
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
    'objectDescribes' | 'recordCounts' | 'parentIds' | 'scope' | 'emailRelationsKept'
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

/** All the relations a run leaves out, and what counting them took. */
export interface RelationsLeftOut extends RelationsWithoutAddress {
  /**
   * The ids of those of a contact, a lead or a user neither the plan nor the
   * target holds: the run ties them to nobody, and leaves them to the platform.
   */
  tiedToNobody: ReadonlySet<string>;
  /**
   * Of the relations among the records to write, how many may be tied to
   * nobody too, at most, their count being out of reach. Absent when none may.
   */
  mayBeUntied?: number;
}

/** How many relations of a plan its run does not write. */
export const relationsNotWritten = ({
  count,
  tiedToNobody,
}: Pick<RelationsLeftOut, 'count' | 'tiedToNobody'>): number => count + tiedToNobody.size;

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
    if (scan.emailRelationsKept !== undefined) {
      const kept = scan.emailRelationsKept.filter((row) => relationLeftOut(lists, row));
      return { count: kept.length, requests: 0, lists };
    }
    if (copiedWhole(scan, EMAIL_RELATION)) {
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

/** Whether a plan copies the whole table of an object it copies. */
export const copiedWhole = (
  { parentIds, scope }: Pick<SchemaScanResult, 'parentIds' | 'scope'>,
  name: string,
): boolean =>
  !parentIds.has(name as ApiName) &&
  !scope.cutShort?.some(({ objectApiName }) => objectApiName === name);

/** The objects of the people a plan copies, by the first characters of their ids: it copies no user. */
const COPIED_PEOPLE = [
  ['003', CONTACT],
  ['00Q', LEAD],
] as const;

/**
 * All the relations of a plan its run leaves out: {@link relationsWithoutAddress},
 * and those of a contact, a lead or a user neither the plan nor the target
 * holds, which the run ties to nobody and does not send
 * ({@link untiedRelations}). The source is asked for those alone that may name
 * one the plan does not copy, and the target for whom they name.
 */
export async function relationsLeftOut(
  reads: EmailRelationsReads & {
    /** What the target answers a query; absent, it is asked nothing, and each it may hold is counted. */
    queryTarget?: SoqlQuery;
  },
  planned: PlanEmailRelations & { scan: Pick<SchemaScanResult, 'personAccounts'> },
): Promise<RelationsLeftOut> {
  const withoutAddress = await relationsWithoutAddress(reads, planned);
  const { count, lists, requests, unread } = withoutAddress;
  const none = { ...withoutAddress, tiedToNobody: new Set<string>() };
  const { plan, scan } = planned;
  const copied = (name: string): number =>
    plan.waves.some(({ objects }) => objects.some((object) => object === name))
      ? (scan.recordCounts.get(name as ApiName) ?? 0)
      : 0;
  if (unread !== undefined || copied(EMAIL_RELATION) === 0) return none;
  const fields = scan.objectDescribes.get(EMAIL_RELATION as ApiName)?.fields ?? [];
  const tie = fields.find(({ name }) => name === TIED_TO);
  if (!tie || !fields.some(({ name }) => name === 'RelationType')) return none;

  const rows = planRowsOf(reads.source, scan);
  const asked = () => requests + rows.requests();
  try {
    /** The ids the plan copies of an object it does not copy whole. */
    const people = new Map<string, ReadonlySet<string> | 'all'>();
    for (const [, name] of COPIED_PEOPLE) {
      if (copied(name) > 0 && copiedWhole(scan, name)) people.set(name, 'all');
    }
    if ((tie.referenceTo ?? []).every((name) => people.get(name) === 'all')) return none;
    for (const [, name] of COPIED_PEOPLE) {
      if (people.has(name) || copied(name) === 0) continue;
      const ids =
        scan.parentIds.get(name as ApiName) ??
        (await rows.rowsOf(name, [])).map(({ Id: id }) => String(id));
      people.set(name, new Set(ids));
    }
    const copiesPerson = (id: string): boolean => {
      const ofObject = people.get(
        COPIED_PEOPLE.find(([prefix]) => id.startsWith(prefix))?.[1] ?? '',
      );
      return ofObject === 'all' || ofObject?.has(id) === true;
    };

    const columns = [TIED_TO, 'RelationType'];
    const wholes = [...people].flatMap(([name, ids]) => (ids === 'all' ? [`'${name}'`] : []));
    const listed = fields.some(({ name }) => name === 'RelationObjectType');
    const conditions = [
      ...rowsNotThePlatforms(EMAIL_RELATION),
      ...(lists.length > 0 ? [relationsOfLists(lists, true)] : []),
      ...(listed && wholes.length > 0 ? [`RelationObjectType NOT IN (${wholes.join(', ')})`] : []),
    ];
    const read =
      scan.emailRelationsKept ??
      (copiedWhole(scan, EMAIL_RELATION)
        ? await rows.rowsWhere(
            EMAIL_RELATION,
            columns,
            conditions.map((condition) => `(${condition})`).join(' AND '),
          )
        : await rows.rowsOf(EMAIL_RELATION, columns));
    const open = read.filter(
      (row) =>
        notSentByACopy(EMAIL_RELATION, row) === undefined &&
        !relationLeftOut(lists, row) &&
        !copiesPerson(String(row[TIED_TO])),
    );
    const untied = await untiedRelations(
      open.map((row) => ({ sent: {}, read: row[TIED_TO] })),
      reads.queryTarget ?? (async () => Promise.reject(new Error('the target was not asked'))),
    );
    // The contact of a person account comes with its account, which only the run tells.
    const broughtByAnAccount = (row: Readonly<Record<string, unknown>>): boolean =>
      (scan.personAccounts.get(ACCOUNT as ApiName) ?? 0) > 0 &&
      String(row[TIED_TO]).startsWith('003');
    const nobody = [...untied.keys()].map((at) => open[at]);
    const maybe = nobody.filter(broughtByAnAccount).length;
    return {
      count,
      lists,
      requests: asked(),
      tiedToNobody: new Set(
        nobody.flatMap((row) => (broughtByAnAccount(row) ? [] : [String(row['Id'])])),
      ),
      ...(maybe > 0 ? { mayBeUntied: maybe } : {}),
    };
  } catch {
    // More of them than are read ahead, or a read refused: each stays counted.
    return { ...none, requests: asked(), mayBeUntied: copied(EMAIL_RELATION) - count };
  }
}

/**
 * A plan and its graph as they are said: less the rows of each object the run
 * reads and does not write (`notWritten`). The run keeps its own.
 */
export function withoutRowsNotWritten<
  P extends Pick<ExecutionPlan, 'totalRecords'>,
  G extends Pick<AutopilotGraph, 'nodes' | 'stats'>,
>(
  { plan, graph }: { plan: P; graph: G },
  notWritten: ReadonlyMap<string, number>,
): { plan: P; graph: G } {
  if (notWritten.size === 0) return { plan, graph };
  const count = [...notWritten.values()].reduce((sum, rows) => sum + rows, 0);
  return {
    plan: { ...plan, totalRecords: plan.totalRecords - count },
    graph: {
      ...graph,
      nodes: graph.nodes.map((node) => {
        const left = notWritten.get(node.objectApiName);
        return left === undefined ? node : { ...node, recordCount: node.recordCount - left };
      }),
      stats: { ...graph.stats, totalRecords: graph.stats.totalRecords - count },
    },
  };
}

/** What a command line says of them under the records of its plan: nothing when there are none. */
export function relationsLeftOutLines({
  count,
  unread,
  tiedToNobody,
  mayBeUntied = 0,
}: Pick<RelationsWithoutAddress, 'count' | 'unread'> &
  Partial<Pick<RelationsLeftOut, 'tiedToNobody' | 'mayBeUntied'>>): string[] {
  if (unread !== undefined) {
    return [
      `  the email relations that go in with no address could not be counted (${unread}): they ` +
        'are among the records above, and the run writes none of them',
    ];
  }
  const nobody = tiedToNobody?.size ?? 0;
  return [
    ...(count > 0 ? [`  ${leftToThePlatformNote(count, emailRelationUntied('address'))}`] : []),
    ...(nobody > 0 ? [`  ${leftToThePlatformNote(nobody, EMAIL_RELATION_UNTIED)}`] : []),
    ...(mayBeUntied > 0 ? [mayBeUntiedLine(mayBeUntied)] : []),
  ];
}

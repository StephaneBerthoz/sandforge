/**
 * The order a clone writes its objects in: parents first by the lookups the
 * rows may not leave empty, in the source or in the target alone, and what
 * the platform asks for beside them — the catalog before its lines, an
 * opportunity's team before its splits, the emails before the tasks.
 */

import {
  isPricebookEntry,
  PRICEBOOK_ENTRY_CURRENCY_FIELD,
  PRICEBOOK_ENTRY_OBJECT,
  type ForgeGraph,
  type ForgeGraphEdge,
  type ForgeGraphNode,
} from '@sandforge/shared';
import {
  ACCOUNT,
  CONTACT,
  contactRelationWriteEdges,
  emailWriteEdges,
  opportunityTeamWriteEdges,
  personAccountWriteEdges,
} from '../../../core/common/platformRecords.js';
import type { FieldInfo } from '../ForgeExecutor.js';
import { CONCURRENT_DESCRIBE_LIMIT } from '../orgConcurrency.js';
import { recordsBeforeTheirPrices } from './PriceCurrencies.js';
import {
  catalogWriteEdges,
  sortNodesForWriting,
  withWhatTheFieldsSayOfEdges,
} from './ScopeResolver.js';
import { syncedQuoteWriteEdges } from './SyncedQuoteLines.js';
import {
  asTheTargetRequires,
  requiredLookupEdges,
  targetMayRequireMore,
} from './targetRequiredLookups.js';

/** Whether an object with these fields prices from the catalog: one of them points at a price. */
function pricesFrom(fieldInfos: readonly FieldInfo[]): boolean {
  return fieldInfos.some(
    (f) => f.isReference && (f.referenceTo ?? []).includes(PRICEBOOK_ENTRY_OBJECT),
  );
}

/**
 * Required parents first, and the catalog as `catalogWriteEdges` lays it
 * out, both read from the fields of the objects written.
 *
 * The graph keeps one edge per pair of objects, and until discovery kept
 * the flag of every sighting of a pair, the one it met first — a parent's
 * list of its children — said nothing of a required lookup: in a real graph
 * the opportunity's line items, the quote's lines and the order's items all
 * read as optional. With optional parents breaking ties, an opportunity that
 * points at a quote pointing back at it waited for it, and its line went
 * first — refused for want of the opportunity. The fields a run described
 * say it plainly, and they still say it of what discovery never walked:
 * the lookups of an object at the edge of the graph, of a starter
 * template's objects, of the selling model options the run adds.
 *
 * And the emails before the tasks, but for those that wait for the task they
 * name: see `emailWriteEdges`.
 *
 * A lookup no write can set orders nothing, as the fields say it of the
 * objects at the edge of discovery too (`withWhatTheFieldsSayOfEdges`); in
 * an org with person accounts, the accounts go before the contacts the
 * platform writes with them: see `personAccountWriteEdges`; and the quotes
 * before the opportunity's products, so that the sync is on as they go in:
 * see `syncedQuoteWriteEdges`; and an opportunity's team members before its
 * splits, which go in only for a member: see `opportunityTeamWriteEdges`.
 *
 * The objects outside the graph the run reads records of for the rows that
 * cannot be written without them are written too, each in a turn of its
 * own: their records first, as any required parent's
 * (`readParentsOutsideTheGraph`).
 *
 * @param fieldsByObject - The source fields of each object the run writes,
 *   as the target requires them (`asTheTargetRequires`).
 * @param orders - Orders a run read page by page adds: see `contactRelationWriteEdges`.
 */
export function writeOrderByFields(
  graph: ForgeGraph,
  fieldsByObject: ReadonlyMap<string, readonly FieldInfo[]>,
  orders: readonly ForgeGraphEdge[] = [],
): ForgeGraphNode[] {
  const objects = new Set(graph.nodes.filter((n) => n.included).map((n) => n.objectApiName));
  const required = requiredLookupEdges(objects, fieldsByObject);
  const lines = [...fieldsByObject].flatMap(([child, fields]) =>
    pricesFrom(fields) ? [child] : [],
  );
  const catalog = catalogWriteEdges(objects, lines);
  // In an org with several currencies, the records lines take their
  // currency from before the prices: see `pricesInTheCurrencyWritten`.
  const priced = fieldsByObject
    .get(PRICEBOOK_ENTRY_OBJECT)
    ?.some((field) => field.name === PRICEBOOK_ENTRY_CURRENCY_FIELD);
  return sortNodesForWriting(withWhatTheFieldsSayOfEdges(graph, fieldsByObject), [
    ...required,
    ...catalog,
    ...(priced ? recordsBeforeTheirPrices(objects, lines, [...required, ...catalog]) : []),
    ...emailWriteEdges(objects),
    ...personAccountWriteEdges(objects, fieldsByObject),
    ...syncedQuoteWriteEdges(objects, fieldsByObject),
    ...opportunityTeamWriteEdges(objects),
    ...orders,
  ]);
}

/** What a run says of the objects it orders before it reads any. */
export interface OrderedRun {
  /** The describe of an object in the source, and in the target. */
  readonly source: (objectApiName: string) => Promise<FieldInfo[]>;
  readonly target: (objectApiName: string) => Promise<FieldInfo[]>;
  /** Whether the run writes the object: one the target takes no record of is ordered on the source alone. */
  readonly writes: (objectApiName: string) => boolean;
  /** The names the run writes the object's fields under, by the source's own. */
  readonly renamed: (objectApiName: string) => Readonly<Record<string, string>> | undefined;
  /** Whether the run was stopped. */
  readonly stopped: () => boolean;
}

/**
 * What the describes of both orgs say of the lookups of `names`, a few
 * objects at a time: the source fields of those in `kept`, as the target
 * requires them (`asTheTargetRequires`), and an edge for each lookup of any
 * of them the target alone requires. Of the others nothing is kept: a clone
 * of the whole org has thousands of objects. Each is described for its own
 * read and write all the same; one whose describe fails says nothing here,
 * its own read reports why.
 */
async function lookupsInBothOrgs(
  run: OrderedRun,
  names: readonly string[],
  kept: ReadonlySet<string>,
): Promise<{ fields: Map<string, readonly FieldInfo[]>; required: ForgeGraphEdge[] }> {
  const objects = new Set(names);
  const fields = new Map<string, readonly FieldInfo[]>();
  const required: ForgeGraphEdge[] = [];
  const said = async (
    describe: OrderedRun['source'],
    name: string,
  ): Promise<FieldInfo[] | undefined> => {
    try {
      return await describe(name);
    } catch {
      return undefined;
    }
  };
  const describedOf = async (name: string): Promise<[string, FieldInfo[]?, FieldInfo[]?]> => {
    const source = await said(run.source, name);
    return source && run.writes(name) && targetMayRequireMore(name, source, objects)
      ? [name, source, await said(run.target, name)]
      : [name, source];
  };
  for (let i = 0; i < names.length && !run.stopped(); i += CONCURRENT_DESCRIBE_LIMIT) {
    const wave = names.slice(i, i + CONCURRENT_DESCRIBE_LIMIT);
    for (const [name, source, target] of await Promise.all(wave.map(describedOf))) {
      if (!source) continue;
      const asked = asTheTargetRequires(name, source, target, run.renamed(name));
      const own = new Set(source);
      const alone = asked.filter((field) => !own.has(field));
      required.push(...requiredLookupEdges(objects, new Map([[name, alone]])));
      if (kept.has(name)) fields.set(name, asked);
    }
  }
  return { fields, required };
}

/**
 * The order a full-table run reads and writes its nodes in, one after the
 * other, when it carries prices: the order a record-scoped run writes them
 * in. Anything else is written in the order the graph's required lookups
 * set, which is the parents-first order wherever no cycle stands in the way.
 *
 * A full-table run writes each node as soon as it has read it, so the order
 * is settled before anything is read — from the fields of every node,
 * described first, as a record-scoped run settles it from what it read.
 * Taken from the graph alone, a line at the edge of discovery, whose
 * lookups were never walked, went before the prices it could not be
 * written without, as it did in a record-scoped run. A node whose describe
 * fails is ordered as one with no lookup: its own read reports why.
 *
 * Without prices the parents-first order was all there was, and it cannot
 * order a cycle: a quote met before the opportunity it cannot be written
 * without, which points back at it, went first, and the platform refuses
 * it there. The plan reads its cycles in this order too.
 *
 * The emails before the tasks, as a record-scoped run writes them: an email
 * on a case waits for the task it names, as it is read (`writeNode`). And
 * the accounts before the contacts in an org with person accounts, which
 * the describes of the two tell — asked only of a run that writes both, and
 * answered from the describes its reads hold: see `personAccountWriteEdges`.
 * And an opportunity's team members before its splits:
 * see `opportunityTeamWriteEdges`. And the accounts before the contacts
 * when the run writes the relations between them: see
 * `contactRelationWriteEdges`. And what a lookup the target alone requires
 * names before the rows that hold it: see `asTheTargetRequires`.
 */
export async function singlePassOrder(
  graph: ForgeGraph,
  run: OrderedRun,
): Promise<ForgeGraphNode[]> {
  const included = graph.nodes.filter((n) => n.included).map((n) => n.objectApiName);
  const objects = new Set(included);
  if (!included.some((name) => isPricebookEntry(name))) {
    const people = [ACCOUNT, CONTACT].filter(() => objects.has(ACCOUNT) && objects.has(CONTACT));
    const { fields, required } = await lookupsInBothOrgs(run, included, new Set(people));
    return sortNodesForWriting(withWhatTheFieldsSayOfEdges(graph, fields), [
      ...required,
      ...emailWriteEdges(objects),
      ...personAccountWriteEdges(objects, fields),
      ...contactRelationWriteEdges(objects, fields, [...graph.edges, ...required]),
      ...opportunityTeamWriteEdges(objects),
    ]);
  }
  const { fields } = await lookupsInBothOrgs(run, included, objects);
  return writeOrderByFields(graph, fields, contactRelationWriteEdges(objects, fields, graph.edges));
}

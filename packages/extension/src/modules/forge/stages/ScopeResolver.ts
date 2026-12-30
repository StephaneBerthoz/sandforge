/**
 * Scope resolution stage of the Forge execution pipeline.
 *
 * Owns everything that decides *which* records a node pulls from the source
 * org: topological ordering of the graph (parents before children, root
 * first in record-scoped mode), scoped vs full-table SOQL construction
 * (including the per-object `LIMIT` cap), and scope-cache seeding so
 * downstream waves can follow FK values back to the root.
 */

import type {
  ForgeFieldExclusionUnmatched,
  ForgeGraph,
  ForgeGraphEdge,
  ForgeGraphNode,
} from '@sandforge/shared';
import {
  PRICEBOOK_ENTRY_OBJECT,
  PRICEBOOK_ENTRY_SELLING_MODEL_FIELD,
  PRICEBOOK_OBJECT,
  SELLING_MODEL_OBJECT,
  SELLING_MODEL_OPTION_OBJECT,
  followedEdges,
  isInsertOnlyField,
  isRequiredLookup,
  isSettableField,
} from '@sandforge/shared';
import type { FieldInfo } from '../ForgeExecutor.js';
import { assertSoqlIdentifier } from '../../../core/common/soqlValidator.js';
import { NATURAL_KEYS, fieldsThatTellRowsNotSent } from '../../../core/common/platformRecords.js';
import { describesNoField } from '../../../core/metadata/describesNoField.js';
import type { RecordScopeCache } from '../RecordScopeCache.js';
import {
  UNSCOPED_NO_PARENT_REASON,
  type LeftOutRows,
  type ScopedSoqlBuilder,
} from '../ScopedSoqlBuilder.js';
import { lookupsBroughtById, lookupsHeldToTheRead } from './ParentsBrought.js';
import { costOfOrder, withCyclesWeighed, type WeighedLookup } from './cycleOrder.js';
import { isHeldOnceRead, type HeldOnceRead } from './usersInLookups.js';

/** The product every price, option and line of the catalog names. */
export const PRODUCT_OBJECT = 'Product2';

/**
 * The catalog — prices, products, selling models and the options that join
 * the two, price books, and the categories products are assigned to with the
 * catalogs that hold them — in the order a record-scoped run reads it, once
 * the rest of the graph has been read, but for what its own rows name (see
 * {@link sortNodesAskedAgain}). A node something reaches from above is
 * read at its turn as well, for the rows under what it reached, and read
 * here all the same: the records read after it name rows of it too.
 *
 * Every sale priced from the catalog points at it, so its scope is what the
 * clone's records name, and it is read once they all have been: its turn in
 * parents-first order comes before the line items that say which prices
 * they use. Read then, a price was scoped by the price books in scope — the
 * opportunity's own, and the standard book matched for the standard prices —
 * and run between two sandboxes, an opportunity with three line items
 * brought 171 prices and all 146 products. Prices come first here because a
 * price names its product, its selling model and its book; the options come
 * after the products and selling models they join.
 *
 * A selling model is as shared as a price book: every price sold under it
 * points at it, and read as any parent in scope is, the one-time model of a
 * real org would have brought its 275 prices.
 *
 * So is a category, which every product assigned to it points at through its
 * assignment, and the catalog that holds the categories. Read as parents in
 * scope, the category a product's assignment named and its catalog brought
 * the whole catalog: run between two sandboxes, a product's clone carried its
 * twenty-four assignments, where the product has one, and its six
 * categories, where that assignment names one. They come last: a category
 * names its catalog, and nothing else of the catalog names either.
 */
export const CATALOG_READ_ORDER: readonly string[] = [
  PRICEBOOK_ENTRY_OBJECT,
  PRODUCT_OBJECT,
  SELLING_MODEL_OBJECT,
  SELLING_MODEL_OPTION_OBJECT,
  PRICEBOOK_OBJECT,
  'ProductCategory',
  'ProductCatalog',
];

/** The objects of {@link CATALOG_READ_ORDER}. */
export const CATALOG_OBJECTS: ReadonlySet<string> = new Set(CATALOG_READ_ORDER);

/**
 * Whether a copy follows a lookup of `objectApiName` to the record it names,
 * wherever discovery stopped: one its rows cannot be written without —
 * required as the platform has it, which is not always as the describe says:
 * an opportunity's line reads as nullable and is refused without its price
 * (`platform-required-fields.ts` in shared) — or the selling model of a price,
 * optional as that lookup is. A book prices a product once per model it is
 * sold under, and a price written without its model is the product's other
 * price over again.
 */
export function followsToItsParent(
  objectApiName: string,
  field: { readonly name: string; readonly nillable?: boolean },
): boolean {
  return (
    isRequiredLookup(objectApiName, field.name, field.nillable) ||
    (objectApiName === PRICEBOOK_ENTRY_OBJECT && field.name === PRICEBOOK_ENTRY_SELLING_MODEL_FIELD)
  );
}

/**
 * The objects of the catalog a graph does not hold at all: neither among the
 * objects it reads nor among those it leaves out — and that the user did not
 * leave out by name.
 *
 * Discovery stops at a cap, and the catalog sits past the records that price
 * from it: run for real at the default cap of fifty objects, a clone of an
 * opportunity held its three line items and not one of their prices. A
 * record's price, its product, its book and its selling model are part of the
 * copy wherever discovery stopped — unless the graph holds the object and
 * leaves it out: excluded, or empty in the whole org. Or unless the user
 * excluded it by name: marked on the graph's node alone, an exclusion of an
 * object discovery never reached was no exclusion, and it came all the same.
 *
 * @param leftOut - The objects the user excluded by name, reached or not.
 */
export function catalogBeyond(
  graph: Pick<ForgeGraph, 'nodes'>,
  leftOut: ReadonlySet<string> = new Set(),
): Set<string> {
  const held = new Set(graph.nodes.map((n) => n.objectApiName));
  return new Set(
    CATALOG_READ_ORDER.filter(
      (objectApiName) => !held.has(objectApiName) && !leftOut.has(objectApiName),
    ),
  );
}

/**
 * The graph with the nodes of the objects the user excluded by name left
 * out, as a node unchecked on the Forge page is: listed, skipped, and never
 * read. The objects discovery never reached have no node, and are left out
 * where a copy would add them (`catalogBeyond`).
 */
export function withObjectsLeftOut<G extends Pick<ForgeGraph, 'nodes'>>(
  graph: G,
  leftOut: ReadonlySet<string>,
): G {
  if (!graph.nodes.some((n) => n.included && leftOut.has(n.objectApiName))) return graph;
  return {
    ...graph,
    nodes: graph.nodes.map((n) =>
      n.included && leftOut.has(n.objectApiName) ? { ...n, included: false } : n,
    ),
  };
}

/**
 * The objects among `targets` — those a lookup can name — that a record id it
 * holds can belong to, told by the three characters every id of an object
 * begins with: the object known to have the id's key prefix, or, when none of
 * them is known to have it, each of them whose prefix is not known.
 *
 * A lookup that can name several objects holds the id of one of them. Taken
 * for an id of each, the quote an email was related to was asked of every
 * object of the graph the lookup could name, and of their children: some
 * forty statements a clone of an opportunity sent, every one empty.
 *
 * @param keyPrefixes - The key prefix of each object known so far, by object.
 */
export function objectsOfId(
  id: string,
  targets: readonly string[],
  keyPrefixes: ReadonlyMap<string, string>,
): readonly string[] {
  if (targets.length < 2) return targets;
  const prefix = id.slice(0, 3);
  const owner = targets.find((target) => keyPrefixes.get(target) === prefix);
  if (owner !== undefined) return [owner];
  return targets.filter((target) => !keyPrefixes.has(target));
}

/**
 * Order graph nodes for execution: parents before children (Kahn's
 * algorithm), with the root object brought to the front when
 * `rootObjectApiName` is provided (record-scoped mode).
 *
 * By the edges discovery followed: a clone from records reads each object
 * under those read before it, and what it reads turns on their order. What
 * it writes goes in by every edge ({@link sortNodesForWriting}).
 *
 * @throws Error when the root is missing from the graph or excluded.
 */
export function sortNodesForExecution(
  graph: ForgeGraph,
  rootObjectApiName?: string,
): ForgeGraphNode[] {
  const sorted = topologicalSort(graph, followedEdges(graph));
  return rootObjectApiName ? bringRootToFront(sorted, rootObjectApiName) : sorted;
}

/** A catalog node asked again once the first pass is done. */
export interface CatalogNodeAskedAgain {
  readonly node: ForgeGraphNode;
  /** The source fields its turn described: what its rows can name. */
  readonly fieldInfos: readonly FieldInfo[];
}

/**
 * The order the nodes asked again once the first pass is done are read in:
 * the nodes put off that the catalog's rows cannot bring into scope, then the
 * catalog in {@link CATALOG_READ_ORDER}, then the nodes put off that its rows
 * can.
 *
 * The catalog is read once, by the ids the records read point at, so each
 * record that can name a row of it has to be read before it — and a node put
 * off can: nothing had named it at its turn, something read since has. Read
 * after the catalog, the asset a line renews — put off, since the line comes
 * after it — names a product and a price no line names, neither is read, and
 * the asset goes to the target without them.
 *
 * What the catalog's rows point at goes the other way — the classification
 * a product is based on, the proration policy of a selling model option: it
 * is read by the ids those rows name. So is whatever the graph reads under
 * one of those, which waits for its rows, and whatever such a row names in
 * turn, which the ids it names are all that bring into scope: the attribute
 * definition an attribute of a classification cannot be written without,
 * and the picklist of that definition. Read before the catalog, a definition
 * nothing had named yet was left out of the clone, and the attribute went to
 * the target without it: REQUIRED_FIELD_MISSING, AttributeDefinitionId. What
 * such a node names of the catalog comes too late for its read, and is read
 * by a second one (`readCatalogAgain` in the executor).
 *
 * The fields of a catalog node's turn say what its rows can name — any
 * object one of its lookups can point at — and the graph's edges what a node
 * is read under, and what its rows can name. The nodes put off keep the order
 * the first pass met them in, parents first, each read after the node that
 * brings it into scope.
 *
 * @param putOff - The nodes put off, in the order the first pass met them.
 * @param catalog - The catalog nodes to read again, put off or read at their turn.
 * @param edges - The graph's edges a read follows (parent→child).
 */
export function sortNodesAskedAgain(
  putOff: readonly ForgeGraphNode[],
  catalog: readonly CatalogNodeAskedAgain[],
  edges: readonly ForgeGraphEdge[],
): ForgeGraphNode[] {
  const inReadOrder = CATALOG_READ_ORDER.flatMap((name) =>
    catalog.filter(({ node }) => node.objectApiName === name),
  );
  const named = new Set(
    inReadOrder.flatMap(({ fieldInfos }) =>
      fieldInfos.flatMap((f) => (f.isReference ? (f.referenceTo ?? []) : [])),
    ),
  );
  const parentsOf = new Map<string, string[]>();
  const childrenOf = new Map<string, string[]>();
  const link = (map: Map<string, string[]>, from: string, to: string): void => {
    const list = map.get(from);
    if (list) list.push(to);
    else map.set(from, [to]);
  };
  for (const { sourceObject, targetObject } of edges) {
    link(parentsOf, targetObject, sourceObject);
    link(childrenOf, sourceObject, targetObject);
  }
  const after: ForgeGraphNode[] = [];
  const readAfter = new Set<string>();
  let before = [...putOff];
  // Round by round, until none is added: those the catalog's rows name, then
  // those read under one read after it, or named by one.
  let round = before.filter((node) => named.has(node.objectApiName));
  while (round.length > 0) {
    for (const node of round) {
      readAfter.add(node.objectApiName);
      after.push(node);
    }
    before = before.filter((node) => !readAfter.has(node.objectApiName));
    round = before.filter(
      ({ objectApiName }) =>
        (parentsOf.get(objectApiName) ?? []).some((parent) => readAfter.has(parent)) ||
        (childrenOf.get(objectApiName) ?? []).some((child) => readAfter.has(child)),
    );
  }
  return [...before, ...inReadOrder.map(({ node }) => node), ...after];
}

/**
 * Whether an edge orders the write: a row of its child can be written with its
 * lookup set, at insert or by the second pass. Not so of a lookup the platform
 * alone fills (`settable: false`): see `isSettableField` in shared.
 */
export function ordersTheWrite(edge: Pick<ForgeGraphEdge, 'settable'>): boolean {
  return edge.settable !== false;
}

/**
 * The graph with what the fields of each child say of the edges to it: an
 * edge whose every lookup of the child that names the parent is one no write
 * can set is marked so (`settable: false`), and one a field of the child can
 * set is not; one with a lookup only an insert sets is marked so
 * (`insertOnly`), and one without is not. An edge of a child whose fields are
 * not given, or none of whose fields names the parent, stays as discovery
 * left it.
 *
 * Discovery marks what it walked. An object at the edge of the graph had its
 * lookups listed by the parent alone, which cannot say whether the child's
 * field can be set: a run that has described the child says it, as it says
 * which of its lookups a row cannot leave empty. Whether only an insert sets
 * a field is the field's own — a master-detail whose parent cannot change,
 * an email's case: field-level security lets a user set a field both ways or
 * neither — so the source's describe says it of the target too.
 *
 * @param fieldsByObject - The source fields of the objects the run writes.
 */
export function withWhatTheFieldsSayOfEdges(
  graph: ForgeGraph,
  fieldsByObject: ReadonlyMap<string, readonly FieldInfo[]>,
): ForgeGraph {
  let changed = false;
  const edges = graph.edges.map((edge): ForgeGraphEdge => {
    const naming = (fieldsByObject.get(edge.targetObject) ?? []).filter(
      (f) => f.isReference && (f.referenceTo ?? []).includes(edge.sourceObject),
    );
    if (naming.length === 0) return edge;
    const settable = naming.some((f) => isSettableField(f));
    const insertOnly = naming.some((f) => isInsertOnlyField(f));
    if (settable === ordersTheWrite(edge) && insertOnly === (edge.insertOnly === true)) {
      return edge;
    }
    changed = true;
    const said: ForgeGraphEdge = { ...edge };
    if (settable) delete said.settable;
    else said.settable = false;
    if (insertOnly) said.insertOnly = true;
    else delete said.insertOnly;
    return said;
  });
  return changed ? { ...graph, edges } : graph;
}

/**
 * Order nodes for writing: every parent a child cannot do without comes
 * first.
 *
 * Kahn's algorithm cannot order the members of a cycle, so it appends them in
 * whatever order the map holds — and a graph of a real org is full of cycles
 * made of optional lookups. That is survivable for a lookup, which is
 * nullified at insert and repaired by the second pass, and fatal for one the
 * platform will not let the record omit: the insert is refused outright and
 * there is nothing left to repair. Run between two sandboxes, that is what
 * kept every line item of a cloned opportunity out of the target — it landed
 * in the same cycle bucket as the price book entry it could not be written
 * without, and went first.
 *
 * So the order is settled on the required edges alone, which in practice do
 * not form cycles, and the optional ones only break ties.
 *
 * Breaking ties is what they did not do. Each object was ranked by its place
 * in the order of the required edges, a place no two objects share, so the
 * optional edges were never asked: an opportunity, met first by discovery,
 * was written before its account and its price book, inserted without them,
 * and patched by the second pass. Among the objects the required edges leave
 * free, the next one written is now the one with the fewest optional parents
 * still to write, and on a tie the one first in the order of every edge — so
 * where nothing but a cycle stands in the way, parents come first.
 *
 * An edge of a lookup no write can set (`settable: false`) orders nothing,
 * required or not: the platform fills the field, and the child never waits
 * for it. Run for real in an org with person accounts, the account's lookup at
 * the contact the platform writes with it made the contact the account's
 * parent, and the contacts went in first.
 *
 * An edge of a lookup only an insert sets (`insertOnly`) breaks ties before
 * the optional ones do: the next object written is the one with the fewest
 * such parents still to write. The second pass fills in a lookup by an
 * update, which the platform refuses for such a field, so one written before
 * its record stays empty for good. It is no required edge all the same: the
 * row goes in without the lookup, a required edge against it wins, and in a
 * cycle of such lookups one of them is written before its record whatever
 * the order — the second pass says it is left empty.
 *
 * Counting the parents still to write picks the next object, not the order:
 * in a cycle, the object with one parent to wait for can be the one whose
 * wait costs a lookup only an insert sets, where another first would have
 * cost none. So the cycles are weighed again (`cycleOrder.ts`), first by
 * their required and insert-only lookups alone — a cycle of a few objects,
 * even inside a large one of optional lookups — then by every lookup, and
 * another order is taken only where it leaves fewer behind.
 *
 * @param orderEdges - Orders the graph does not hold as lookups, kept like
 *   required edges: the catalog's, see {@link catalogWriteEdges}.
 */
export function sortNodesForWriting(
  graph: ForgeGraph,
  orderEdges: readonly ForgeGraphEdge[] = [],
): ForgeGraphNode[] {
  const ordering = graph.edges.filter(ordersTheWrite);
  const requiredEdges = [...ordering.filter((e) => e.required === true), ...orderEdges];
  const insertOnlyEdges = ordering.filter((e) => e.insertOnly === true && e.required !== true);
  const namesInOrder = (required: ForgeGraphEdge[], insertOnly: ForgeGraphEdge[]): string[] =>
    sortedByParentsLeft(graph, ordering, required, insertOnly).map((n) => n.objectApiName);

  // Between two objects the run writes: one left out is written in no order.
  const included = new Set(graph.nodes.filter((n) => n.included).map((n) => n.objectApiName));
  const weighed = (
    edges: readonly ForgeGraphEdge[],
    left: WeighedLookup['left'],
  ): WeighedLookup[] =>
    edges
      .filter((e) => included.has(e.sourceObject) && included.has(e.targetObject))
      .map((e) => ({ parent: e.sourceObject, child: e.targetObject, left }));
  const setAtInsert = [
    ...weighed(requiredEdges, 'required'),
    ...weighed(insertOnlyEdges, 'insertOnly'),
  ];
  const lookups = [
    ...setAtInsert,
    ...weighed(
      ordering.filter((e) => e.required !== true && e.insertOnly !== true),
      'filled',
    ),
  ];
  const cheaper = (order: string[], than: string[], by: readonly WeighedLookup[]): boolean =>
    costOfOrder(order, by) < costOfOrder(than, by);

  let order = namesInOrder(requiredEdges, insertOnlyEdges);
  const atInsert = withCyclesWeighed(order, setAtInsert);
  if (cheaper(atInsert, order, setAtInsert)) {
    const at = new Map(atInsert.map((name, index) => [name, index]));
    const honored = insertOnlyEdges.filter(
      (e) => (at.get(e.sourceObject) ?? 0) < (at.get(e.targetObject) ?? 0),
    );
    const again = namesInOrder([...requiredEdges, ...honored], []);
    if (cheaper(again, order, lookups)) order = again;
  }
  const throughout = withCyclesWeighed(order, lookups);
  if (cheaper(throughout, order, lookups)) order = throughout;
  const byName = new Map(graph.nodes.map((n) => [n.objectApiName, n]));
  return order.flatMap((name) => byName.get(name) ?? []);
}

/**
 * The nodes in the order {@link sortNodesForWriting} starts from: the
 * required edges kept, and the next object written the one with the fewest
 * parents still to write.
 *
 * @param ordering - Every edge that orders the write, the two lists below among them.
 */
function sortedByParentsLeft(
  graph: ForgeGraph,
  ordering: readonly ForgeGraphEdge[],
  requiredEdges: readonly ForgeGraphEdge[],
  insertOnlyEdges: readonly ForgeGraphEdge[],
): ForgeGraphNode[] {
  if (requiredEdges.length === 0 && insertOnlyEdges.length === 0) {
    return topologicalSort(graph, ordering);
  }

  const names = new Set(graph.nodes.map((n) => n.objectApiName));
  const full = topologicalSort(graph, ordering);
  const fullIndex = new Map(full.map((node, index) => [node.objectApiName, index]));
  const requiredParents = new Map<string, Set<string>>();
  const requiredChildren = new Map<string, Set<string>>();
  const optionalParents = new Map<string, Set<string>>();
  const link = (map: Map<string, Set<string>>, from: string, to: string): void => {
    const set = map.get(from) ?? new Set<string>();
    set.add(to);
    map.set(from, set);
  };
  for (const edge of requiredEdges) {
    const { sourceObject: parent, targetObject: child } = edge;
    if (parent === child || !names.has(parent) || !names.has(child)) continue;
    link(requiredParents, child, parent);
    link(requiredChildren, parent, child);
  }
  for (const edge of ordering) {
    const { sourceObject: parent, targetObject: child } = edge;
    if (parent === child || !names.has(parent) || !names.has(child)) continue;
    if (requiredParents.get(child)?.has(parent)) continue;
    // A parent that must itself come after the child — an order the run sets,
    // the accounts before the contacts of their relations — is none the child
    // waits for. Counted, it kept the account one parent behind an object
    // whose one parent is the account, which the graph's order then wrote
    // first, without its account, for the second pass to fill in.
    if (requiredParents.get(parent)?.has(child)) continue;
    link(optionalParents, child, parent);
  }
  const optionalChildren = new Map<string, Set<string>>();
  for (const [child, parents] of optionalParents) {
    for (const parent of parents) link(optionalChildren, parent, child);
  }
  const insertOnlyParents = new Map<string, Set<string>>();
  const insertOnlyChildren = new Map<string, Set<string>>();
  for (const { sourceObject: parent, targetObject: child } of insertOnlyEdges) {
    if (parent === child || !names.has(parent) || !names.has(child)) continue;
    if (requiredParents.get(child)?.has(parent)) continue;
    link(insertOnlyParents, child, parent);
    link(insertOnlyChildren, parent, child);
  }

  const requiredLeft = new Map<string, number>();
  const insertOnlyLeft = new Map<string, number>();
  const optionalLeft = new Map<string, number>();
  for (const name of names) {
    requiredLeft.set(name, requiredParents.get(name)?.size ?? 0);
    insertOnlyLeft.set(name, insertOnlyParents.get(name)?.size ?? 0);
    optionalLeft.set(name, optionalParents.get(name)?.size ?? 0);
  }
  /** Whether `name` goes before `other`: fewer parents of a lookup only an insert sets to wait for, then fewer optional ones, then the order of every edge. */
  const goesBefore = (name: string, other: string): boolean => {
    for (const left of [insertOnlyLeft, optionalLeft, fullIndex]) {
      const mine = left.get(name) ?? 0;
      const theirs = left.get(other) ?? 0;
      if (mine !== theirs) return mine < theirs;
    }
    return false;
  };
  const ready = new Set([...names].filter((name) => requiredLeft.get(name) === 0));
  const byName = new Map(graph.nodes.map((n) => [n.objectApiName, n]));
  const sorted: ForgeGraphNode[] = [];
  const written = new Set<string>();
  while (ready.size > 0) {
    let next: string | undefined;
    for (const name of ready) {
      if (next === undefined || goesBefore(name, next)) next = name;
    }
    if (next === undefined) break;
    ready.delete(next);
    written.add(next);
    const node = byName.get(next);
    if (node) sorted.push(node);
    for (const child of requiredChildren.get(next) ?? []) {
      const left = (requiredLeft.get(child) ?? 1) - 1;
      requiredLeft.set(child, left);
      if (left === 0 && !written.has(child)) ready.add(child);
    }
    for (const child of insertOnlyChildren.get(next) ?? []) {
      insertOnlyLeft.set(child, (insertOnlyLeft.get(child) ?? 1) - 1);
    }
    for (const child of optionalChildren.get(next) ?? []) {
      optionalLeft.set(child, (optionalLeft.get(child) ?? 1) - 1);
    }
  }
  // Members of a cycle of required edges, which no order satisfies: as Kahn's
  // algorithm leaves them, in the graph's order.
  for (const node of graph.nodes) {
    if (!written.has(node.objectApiName)) sorted.push(node);
  }
  return sorted;
}

/**
 * The order the catalog is written in, whatever order discovery met it in:
 * products and selling models, then the options that join them, then the
 * prices — the standard ones first, inside the prices' own write — then
 * every line that prices from them.
 *
 * Discovery only knows an edge it walked, and at the edge of a graph it
 * walks nothing: two levels around an opportunity, the price, the quote line
 * and the order item were all met and none of them walked, so nothing said a
 * line needs its price, and the lines went first. The product came before its
 * prices only because discovery happened to meet it first. An option is no
 * lookup at all — the platform refuses a price without one, and no describe
 * says so.
 *
 * @param objects - The objects the run writes; an edge is kept between two of them only.
 * @param lines - Of those, the ones whose records point at a price.
 */
export function catalogWriteEdges(
  objects: ReadonlySet<string>,
  lines: readonly string[],
): ForgeGraphEdge[] {
  const order: Array<readonly [string, string]> = [
    [PRODUCT_OBJECT, SELLING_MODEL_OPTION_OBJECT],
    [SELLING_MODEL_OBJECT, SELLING_MODEL_OPTION_OBJECT],
    [PRODUCT_OBJECT, PRICEBOOK_ENTRY_OBJECT],
    [SELLING_MODEL_OBJECT, PRICEBOOK_ENTRY_OBJECT],
    [SELLING_MODEL_OPTION_OBJECT, PRICEBOOK_ENTRY_OBJECT],
    [PRICEBOOK_OBJECT, PRICEBOOK_ENTRY_OBJECT],
    ...lines.map((line) => [PRICEBOOK_ENTRY_OBJECT, line] as const),
  ];
  return order
    .filter(([before, after]) => before !== after && objects.has(before) && objects.has(after))
    .map(([sourceObject, targetObject]) => ({
      sourceObject,
      targetObject,
      relationshipName: `${sourceObject}Before${targetObject}`,
      type: 'lookup',
      required: true,
    }));
}

/**
 * The fields a run reads of a row for its own work besides writing it, kept
 * in the read of an object whose rows leave them out (`fieldExclusions`): the
 * id; the name reference data is matched by; the currency a row's amounts are
 * converted from; what tells a person account from a business one; the flag
 * that keeps the active one of two prices of a product; the status an order
 * or a contract is given back past Draft, and an invitee's answer; what tells
 * the rows no copy sends (`fieldsThatTellRowsNotSent`), without which each
 * copy of an event would go in as an event; the fields a record the platform
 * holds once is matched by (`NATURAL_KEYS`).
 */
const READ_FOR_THE_RUN: ReadonlySet<string> = new Set([
  'Id',
  'Name',
  'CurrencyIsoCode',
  'IsPersonAccount',
  'IsActive',
  'Status',
  'IsWhat',
  'IsInvitee',
  'Response',
  'RespondedDate',
  ...fieldsThatTellRowsNotSent('Event'),
  ...Object.values(NATURAL_KEYS).flat(),
]);

/**
 * The fields a read of an object selects: every field it can query, but those
 * its rows leave out (`fieldExclusions`), which the run would read only to
 * drop before the write. A lookup is read all the same — the records it names
 * are what the scope walks to, and what a row that cannot be written without
 * them waits for — and so is a field the run reads for its own work
 * ({@link READ_FOR_THE_RUN}).
 *
 * The exclusions were applied as the rows were written, and every read
 * selected every field: a field left out for the personal data it holds was
 * read from the source all the same, and held with the rows until the write.
 *
 * @param leftOut - The fields the object's rows leave out, by API name.
 */
export function fieldsToSelect(
  fields: readonly FieldInfo[],
  leftOut: readonly string[] | undefined,
): string[] {
  const dropped = new Set(leftOut ?? []);
  return fields
    .filter(
      (field) =>
        field.queryable &&
        (!dropped.has(field.name) || field.isReference || READ_FOR_THE_RUN.has(field.name)),
    )
    .map((field) => field.name);
}

/**
 * The columns a read of `objectApiName` selects: {@link fieldsToSelect}, its
 * id alone where the rows leave out every other field.
 *
 * @throws When the source describes no field of the object: read by its ids
 *   alone, each record was created in the target with nothing in it.
 */
export function columnsToRead(
  objectApiName: string,
  fields: readonly FieldInfo[],
  leftOut: readonly string[] | undefined,
): string[] {
  if (fields.length === 0) throw new Error(describesNoField(objectApiName, 'source org'));
  const columns = fieldsToSelect(fields, leftOut);
  return columns.length > 0 ? columns : ['Id'];
}

/** What {@link matchFieldExclusions} makes of the fields the user left out. */
export interface FieldExclusionsMatched {
  /** The exclusions under the names the source gives its objects and fields. */
  exclusions: Record<string, string[]>;
  /** Those that name no object or no field of the source, in the order given. */
  unmatched: ForgeFieldExclusionUnmatched[];
}

/** The most edits between a name given and one of the source's for this one to be said its likely meaning. */
const NEAREST_EDITS = 2;

/** The edits that turn `a` into `b`, a letter added, removed or changed each (Levenshtein). */
function editsBetween(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      current[j] = Math.min(
        previous[j] + 1,
        current[j - 1] + 1,
        previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    previous = current;
  }
  return previous[b.length];
}

/** The one of `names` nearest `given`, at most {@link NEAREST_EDITS} edits away, the case aside. */
export function nearestName(given: string, names: readonly string[]): string | undefined {
  const lower = given.toLowerCase();
  let best: { name: string; edits: number } | undefined;
  for (const name of names) {
    const edits = editsBetween(lower, name.toLowerCase());
    if (edits <= NEAREST_EDITS && edits < lower.length && (!best || edits < best.edits)) {
      best = { name, edits };
    }
  }
  return best?.name;
}

/**
 * The fields the user left out (`fieldExclusions`), matched to the source's
 * objects and fields whatever their case, and those that name nothing there.
 *
 * Every reader of the exclusions compares a field's name at its exact case:
 * typed `contact.email`, an exclusion left nothing out, and every contact went
 * to the target with the email address the user believed kept back. A name
 * that is no field at all was said nowhere. Matched here once, every reader
 * meets the source's names; one that names nothing is kept as given, which
 * leaves nothing out, and said.
 *
 * @param objects - The objects of the source the caller knows, by the names the source gives them.
 * @param fieldsOf - The fields of an object, by the names the source gives
 *   them; `undefined` when the source has no such object, `null` when it
 *   could not be read, an exclusion of it then kept as given and not said.
 */
export function matchFieldExclusions(
  exclusions: Readonly<Record<string, readonly string[]>>,
  objects: readonly string[],
  fieldsOf: (objectApiName: string) => readonly string[] | null | undefined,
): FieldExclusionsMatched {
  const matched: Record<string, string[]> = {};
  const unmatched: ForgeFieldExclusionUnmatched[] = [];
  for (const [given, fields] of Object.entries(exclusions)) {
    const object = objects.find((name) => name.toLowerCase() === given.toLowerCase()) ?? given;
    const known = fieldsOf(object);
    const kept = (matched[object] ??= []);
    for (const field of fields) {
      const named = known?.find((name) => name.toLowerCase() === field.toLowerCase());
      if (named === undefined && known !== null) {
        const nearest = known === undefined ? undefined : nearestName(field, known);
        unmatched.push({
          objectApiName: object,
          field,
          missing: known === undefined ? 'object' : 'field',
          ...(nearest !== undefined ? { nearest } : {}),
        });
      }
      const name = named ?? field;
      if (!kept.includes(name)) kept.push(name);
    }
  }
  return { exclusions: matched, unmatched };
}

/** Inputs for {@link buildNodeQuery}. */
export interface NodeQueryInput {
  /** The graph node about to be queried. */
  node: ForgeGraphNode;
  /** All edges from the discovery graph (parent→child convention). */
  edges: readonly ForgeGraphEdge[];
  /** Source-org field metadata for the node. */
  fieldInfos: FieldInfo[];
  /** Scoped SOQL builder — present only in record-scoped mode. */
  scopedBuilder: ScopedSoqlBuilder | null;
  /** Scope cache — present only in record-scoped mode. */
  scopeCache: RecordScopeCache | null;
  /** API name of the root object (scoped mode). */
  rootObjectApiName?: string;
  /** The original record ID supplied by the user (scoped mode). */
  rootRecordId?: string;
  /**
   * The records a query chose, as the run's roots (scoped mode): read by
   * their ids in place of `rootRecordId`. See `ScopedSoqlBuildOpts.rootRecordIds`.
   */
  rootRecordIds?: ReadonlySet<string>;
  /** Per-object extra WHERE fragment (`ExecuteOptions.objectSoqlFilters`). */
  extraWhere?: string;
  /** Per-object hard cap appended as `LIMIT N` when > 0. */
  maxRecordsPerObject?: number;
  /**
   * The fields the node's rows leave out (`ExecuteOptions.fieldExclusions`),
   * left out of what it selects: see {@link fieldsToSelect}.
   */
  fieldsLeftOut?: readonly string[];
  /**
   * Objects the run reads or maps (scoped mode): only a required lookup at
   * one of them narrows a read. See `ScopedSoqlBuildOpts.readObjects`.
   */
  readObjects?: ReadonlySet<string>;
  /**
   * The objects whose records the run reads by id for the rows under the root
   * that need them (scoped mode, `objectsBroughtById`). Left off, none is.
   */
  broughtById?: ReadonlySet<string>;
  /**
   * Objects every record pointing at them shares (scoped mode). See
   * `ScopedSoqlBuildOpts.catalog`.
   */
  catalog?: ReadonlySet<string>;
  /**
   * The run finds the users its rows name again in the target (scoped mode).
   * See `ScopedSoqlBuildOpts.usersToo`.
   */
  usersToo?: boolean;
  /**
   * The objects a filter of the user's keeps records of out of the run (scoped
   * mode, `objectsFiltered`). Left off, the run brings whatever a row needs.
   */
  filtered?: ReadonlySet<string>;
  /**
   * The root's object is read a second time (scoped mode). See
   * `ScopedSoqlBuildOpts.rootReadAgain`.
   */
  rootReadAgain?: boolean;
  /**
   * Read only the rows under these parents (scoped mode). See
   * `ScopedSoqlBuildOpts.under`.
   */
  under?: ReadonlySet<string>;
  /**
   * A run of whole tables read page by page: its rows come in the order of
   * their ids, so a page ends where the next begins and a run stopped part
   * way resumes after the last id it wrote (`afterId`). Not read in scoped
   * mode, whose reads are held to the rows a record reaches.
   */
  inIdOrder?: { afterId?: string };
}

/** The statements that read one node's records, as {@link queryNodeRecords} runs them. */
export interface NodeQuery {
  kind: 'query';
  /**
   * SOQL to run in order. More than one only when a scope's Id lists do not
   * fit one query URI, or when rows are read both by id and under a parent;
   * the rows are then merged by `Id`.
   */
  statements: string[];
  /**
   * Per-object cap. Every statement asks for one row more (`LIMIT N+1`): one
   * there means the object holds more than the cap, which the run says
   * (`queryNodeRecords`'s `capped`), where a read cut at the cap said nothing.
   */
  limit?: number;
  /**
   * How many statements, from the first, read rows by the ids rows already
   * read point at; the rest read rows the run reached from above. Absent
   * when none reads by id.
   */
  byIdCount?: number;
  /**
   * Of a clone from records (`rootRecordIds`), the objects whose rows in
   * scope the statements read rows under — a contact's cases read under the
   * account as under the contact. Absent when they read under none — the
   * roots, rows read by id —, and from any other run.
   */
  readUnder?: string[];
  /** The rows under a parent in scope the read leaves out: see `ScopedSoqlResult.leftOut`. */
  leftOut?: LeftOutRows;
  /**
   * What the rows read from above are held to once they came: see
   * `ScopedSoqlResult.heldOnceRead`. Absent when nothing.
   */
  heldOnceRead?: HeldOnceRead[];
}

/**
 * Result of {@link buildNodeQuery}: either the statements to run, or
 * `'skip'` with the reason the node is out of scope (caller skips the node
 * and surfaces the reason in the error report).
 */
export type NodeQueryResult = NodeQuery | { kind: 'skip'; reason: string };

/**
 * Build the SOQL for one node: scoped to the transitive closure of the
 * root record when a scope builder is available, full-table otherwise
 * (narrowed by the object's filter when it has one).
 * Appends `LIMIT N` when a positive per-object cap is configured.
 *
 * @throws When the source describes no field of the object ({@link columnsToRead}).
 */
export function buildNodeQuery(input: NodeQueryInput): NodeQueryResult {
  const queryFields = columnsToRead(
    input.node.objectApiName,
    input.fieldInfos,
    input.fieldsLeftOut,
  );

  let statements: string[];
  let byIdCount = 0;
  let readUnder: string[] = [];
  let leftOut: LeftOutRows | undefined;
  let heldOnceRead: HeldOnceRead[] | undefined;
  // The roots' own read is held to the most roots the run takes, never to
  // the cap on each object: cut there, a query's records would be cloned in
  // part, at an order nobody chose.
  let rootsRead = false;
  const rooted = Boolean(input.rootRecordId) || input.rootRecordIds !== undefined;
  if (
    input.scopedBuilder &&
    input.scopeCache &&
    input.rootObjectApiName &&
    rooted &&
    input.node.objectApiName === SELLING_MODEL_OPTION_OBJECT &&
    input.node.objectApiName !== input.rootObjectApiName &&
    input.catalog?.has(SELLING_MODEL_OPTION_OBJECT)
  ) {
    const options = sellingModelOptionStatements(
      input.scopedBuilder,
      input.scopeCache,
      queryFields,
      input.extraWhere,
    );
    if (!options) return { kind: 'skip', reason: UNSCOPED_NO_PARENT_REASON };
    statements = options;
    byIdCount = statements.length;
  } else if (input.scopedBuilder && input.scopeCache && input.rootObjectApiName && rooted) {
    const scopeFields = input.fieldInfos
      .filter((f) => f.isReference)
      .map((f) => ({
        name: f.name,
        type: 'reference',
        referenceTo: f.referenceTo ?? [],
        nillable: f.nillable,
      }));
    const scopeResult = input.scopedBuilder.build({
      node: input.node,
      fields: scopeFields,
      selectFields: queryFields,
      edges: input.edges,
      cache: input.scopeCache,
      rootObjectApiName: input.rootObjectApiName,
      ...(input.rootRecordIds !== undefined
        ? { rootRecordIds: input.rootRecordIds }
        : { rootRecordId: input.rootRecordId }),
      extraWhere: input.extraWhere,
      // An object is read once, so its read has to take what every edge
      // brings to it: the rows already read point at, and its rows under a
      // parent in scope. A clone of an account whose lookup names one of its
      // contacts read that contact and none of the others.
      everyEdge: true,
      readObjects: input.readObjects,
      broughtBy: lookupsBroughtById(
        input.node.objectApiName,
        input.fieldInfos,
        input.broughtById,
        input.fieldsLeftOut,
      ),
      catalog: input.catalog,
      rootReadAgain: input.rootReadAgain,
      under: input.under,
      usersToo: input.usersToo,
      heldToTheRead: lookupsHeldToTheRead(input.node.objectApiName, scopeFields, input),
    });
    if (!scopeResult.scoped) {
      return { kind: 'skip', reason: scopeResult.reason };
    }
    statements = scopeResult.statements;
    byIdCount = scopeResult.byIdCount;
    leftOut = scopeResult.leftOut;
    heldOnceRead = scopeResult.heldOnceRead;
    rootsRead = scopeResult.scope === 'root' && input.rootRecordIds !== undefined;
    // Said of a clone from records alone: a clone of one record reads as it did.
    if (
      input.rootRecordIds !== undefined &&
      (scopeResult.scope === 'parent-fk' || scopeResult.scope === 'self-and-parent-fk')
    ) {
      readUnder = scopeResult.parentObjectsUsed;
    }
  } else {
    // Outside scoped mode the object's filter is its whole WHERE clause. This
    // is how a SOQL-mode run applies its query's WHERE to the object after FROM;
    // without it that object was read from its whole table.
    const terms = [
      ...(input.extraWhere ? [`(${input.extraWhere})`] : []),
      ...(input.inIdOrder?.afterId !== undefined
        ? [`Id > ${soqlIdLiteral(input.inIdOrder.afterId)}`]
        : []),
    ];
    const where = terms.length > 0 ? ` WHERE ${terms.join(' AND ')}` : '';
    const order = input.inIdOrder ? ' ORDER BY Id' : '';
    statements = [
      `SELECT ${queryFields.join(', ')} FROM ${assertSoqlIdentifier(input.node.objectApiName)}${where}${order}`,
    ];
  }

  const byId = {
    ...(byIdCount > 0 ? { byIdCount } : {}),
    ...(readUnder.length > 0 ? { readUnder: [...readUnder] } : {}),
    ...(leftOut ? { leftOut } : {}),
    ...(heldOnceRead ? { heldOnceRead } : {}),
  };
  // Math.floor on positive non-integers is safe; guard against
  // negatives or NaN that would produce MALFORMED_QUERY.
  if (!rootsRead && input.maxRecordsPerObject && input.maxRecordsPerObject > 0) {
    const cap = Math.floor(input.maxRecordsPerObject);
    if (cap > 0) return cappedQuery(statements, cap, byId);
  }
  return { kind: 'query', statements, ...byId };
}

/**
 * `statements` read under a cap of `cap` rows: each asks for one row more,
 * which tells a read cut at the cap from one that read every row.
 */
export function cappedQuery(
  statements: readonly string[],
  cap: number,
  byId: Pick<NodeQuery, 'byIdCount' | 'readUnder' | 'leftOut' | 'heldOnceRead'> = {},
): NodeQuery {
  return {
    kind: 'query',
    statements: statements.map((s) => `${s} LIMIT ${cap + 1}`),
    limit: cap,
    ...byId,
  };
}

/**
 * A record id as a SOQL literal. The id a run resumes after comes from a file
 * the run wrote, read back: anything but an id's 15 or 18 letters and digits
 * is refused rather than put in a statement.
 */
function soqlIdLiteral(id: string): string {
  if (!/^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/.test(id)) {
    throw new Error(`Not a record id to resume after: ${JSON.stringify(id.slice(0, 40))}`);
  }
  return `'${id}'`;
}

/**
 * The statements that read the options of the products in scope under the
 * selling models in scope — however either was reached — or `undefined` when
 * the run holds none of one of them.
 *
 * Not a row shared by every sale, as the rest of the catalog is, but part of
 * the product it belongs to: the platform will not take a price for the
 * product under the model without it. Held to the selling models in scope,
 * which the prices name, because an option cannot be written without its
 * model. Read by these ids alone, so no option brings anything under it.
 */
function sellingModelOptionStatements(
  builder: ScopedSoqlBuilder,
  cache: RecordScopeCache,
  selectFields: string[],
  extraWhere: string | undefined,
): string[] | undefined {
  const products = cache.scopeOf(PRODUCT_OBJECT);
  const models = cache.scopeOf(SELLING_MODEL_OBJECT);
  if (!products || products.size === 0 || !models || models.size === 0) return undefined;
  return builder.buildJoining({
    objectApiName: SELLING_MODEL_OPTION_OBJECT,
    selectFields,
    split: { field: 'Product2Id', ids: products },
    whole: { field: 'ProductSellingModelId', ids: models },
    extraWhere,
  });
}

/** Whether a node's query reads any row from above: the root, or rows under a parent in scope. */
export function readsFromAbove(query: NodeQuery): boolean {
  return (query.byIdCount ?? 0) < query.statements.length;
}

/**
 * Run a node's statements against the source org and return its records.
 *
 * A chunked scope asks for the same row twice when it matches FK clauses that
 * landed in different statements; inserting both copies would clone the
 * record twice, so rows are kept once per `Id`. The per-object cap sits on
 * each statement, which bounds a single read but not their sum, so it is
 * enforced again here and the remaining statements are not sent once a row
 * past it is read. That row is no row of the run: it says the object holds
 * more than the cap (`capped`). Cut at the cap without a word, a clone of an
 * account with 250 cases took 100 of them, read in no order, and said
 * "Success".
 *
 * @param reached - When given, receives the ids of the rows a statement
 *   after the first `byIdCount` returned: the rows the run reached from
 *   above, including one a read by id returned as well.
 * @param capped - Told when the object holds more rows than `query.limit`,
 *   which the run read no more of.
 */
export async function queryNodeRecords(
  query: NodeQuery,
  queryRecords: (soql: string) => Promise<Record<string, unknown>[]>,
  reached?: Set<string>,
  capped?: () => void,
): Promise<Record<string, unknown>[]> {
  const byIdCount = query.byIdCount ?? 0;
  const limit = query.limit;
  /**
   * The rows of a statement the run takes. One that came back full may hold
   * more of them past what it was cut at, whatever is left of it here.
   */
  const rowsOf = async (soql: string, index: number): Promise<Record<string, unknown>[]> => {
    const rows = await queryRecords(soql);
    if (query.heldOnceRead === undefined || index < byIdCount) return rows;
    const kept = rows.filter((row) => isHeldOnceRead(row, query.heldOnceRead));
    if (limit !== undefined && rows.length > limit && kept.length <= limit) capped?.();
    return kept;
  };
  /** Drop the row past the cap, out of what was reached too, and say the object holds more. */
  const cutAtTheCap = (rows: Record<string, unknown>[]): Record<string, unknown>[] => {
    if (limit === undefined || rows.length <= limit) return rows;
    for (const row of rows.slice(limit)) {
      if (typeof row['Id'] === 'string') reached?.delete(row['Id']);
    }
    capped?.();
    return rows.slice(0, limit);
  };
  if (query.statements.length === 1) {
    const rows = await rowsOf(query.statements[0], 0);
    if (reached && byIdCount === 0) {
      for (const row of rows) if (typeof row['Id'] === 'string') reached.add(row['Id']);
    }
    return cutAtTheCap(rows);
  }
  const records: Record<string, unknown>[] = [];
  const seen = new Set<string>();
  for (const [index, soql] of query.statements.entries()) {
    for (const record of await rowsOf(soql, index)) {
      const id = record['Id'];
      if (typeof id === 'string') {
        if (reached && index >= byIdCount) reached.add(id);
        if (seen.has(id)) continue;
        seen.add(id);
      }
      records.push(record);
      if (limit !== undefined && records.length > limit) return cutAtTheCap(records);
    }
  }
  return records;
}

/** How {@link seedOwnIds} and {@link seedScopeCache} leave the node's scope. */
export interface SeedOptions {
  /**
   * Whether the node's read is done, settling its scope. False for a read to
   * be done again: the scope stays open, and every ID of the object met until
   * then is one that read fetches. Defaults to true.
   */
  settle?: boolean;
  /**
   * The key prefix of each object known so far, by object: an ID a lookup
   * naming several objects holds goes to the one it can belong to (see
   * {@link objectsOfId}). Left out, it goes to each of them.
   */
  keyPrefixes?: ReadonlyMap<string, string>;
}

/**
 * Register a node's own record IDs in the scope cache. Used by every
 * branch that queried source records — including the reference-data and
 * dry-run branches — so FK propagation keeps working downstream.
 *
 * The node's read is done, so its scope is settled here: an ID of this
 * object met later — through the node's own self-lookup, or a lookup of a
 * row read after it — no longer puts its children in scope. A read to be done
 * again leaves it open (`settle: false`).
 */
export function seedOwnIds(
  scopeCache: RecordScopeCache,
  objectApiName: string,
  records: Record<string, unknown>[],
  { settle = true }: SeedOptions = {},
): void {
  const ownIds: string[] = [];
  for (const rec of records) {
    const id = rec['Id'];
    if (typeof id === 'string' && id) ownIds.push(id);
  }
  if (settle) scopeCache.addRead(objectApiName, ownIds);
  else scopeCache.add(objectApiName, ownIds);
}

/**
 * Seed the cache with this node's IDs and extract FK values for downstream
 * multi-hop scoping (e.g. Case.AccountId → Account, then Account.OwnerId → User).
 *
 * An ID a lookup naming several objects holds goes to the objects it can
 * belong to, as far as `keyPrefixes` tells. Put in scope as an ID of each, the
 * quote an email was related to was asked of every object of the graph the
 * lookup could name — a calculation procedure, a document template, an
 * expression set — each in a statement bound to come back empty, and the
 * children of each were asked for it again.
 */
export function seedScopeCache(
  scopeCache: RecordScopeCache,
  objectApiName: string,
  records: Record<string, unknown>[],
  fieldInfos: FieldInfo[],
  options: SeedOptions = {},
): void {
  seedOwnIds(scopeCache, objectApiName, records, options);

  const keyPrefixes = options.keyPrefixes ?? new Map<string, string>();
  const refFieldsWithTargets = fieldInfos.filter(
    (f) => f.isReference && f.referenceTo && f.referenceTo.length > 0,
  );
  for (const field of refFieldsWithTargets) {
    const targets = field.referenceTo ?? [];
    for (const rec of records) {
      const value = rec[field.name];
      if (typeof value !== 'string' || !value) continue;
      for (const target of objectsOfId(value, targets, keyPrefixes)) {
        scopeCache.add(target, [value]);
      }
    }
  }
}

/**
 * Reorder a topologically sorted list so the root object comes first while
 * preserving the relative order of all other nodes. Used in record-scoped
 * mode to guarantee the root record (and the FK values it carries) populate
 * the scope cache before any sibling node from the same cycle wave runs.
 *
 * Throws if the root is excluded from the graph. In scoped mode
 * the root *must* be cloned; otherwise every child that references it
 * orphan-nullifies its FK silently, producing a disconnected clone.
 * The error surfaces to the UI so the user can either include the root
 * or drop scoped mode.
 *
 * `included === false` carries two unrelated facts. Discovery
 * clears it for a node the user deliberately left out, and also for one the
 * org would not let it measure — a describe or a `SELECT COUNT()` refused,
 * which discovery marks with `status: 'error'` and the reason in `errors`.
 * Discovery counts the root by its id and keeps a node whose count got no
 * answer in time, so what is left of the second case is an org that would not
 * describe or count the record's object, and would not read it either: the
 * two cases get two distinct messages, each with what can work. The first
 * advised discovery again "instead of re-including the node", when the count
 * of the root's whole table ran past the panel's wait every time; the second
 * named a "non-scoped mode" no clone has.
 */
function bringRootToFront(nodes: ForgeGraphNode[], rootObjectApiName: string): ForgeGraphNode[] {
  const rootIndex = nodes.findIndex((n) => n.objectApiName === rootObjectApiName);
  if (rootIndex < 0) {
    throw new Error(
      `Cannot run scoped clone with root "${rootObjectApiName}" missing from the graph. ` +
        `The root node was excluded or filtered out — re-include it before executing.`,
    );
  }
  const rootNode = nodes[rootIndex];
  if (!rootNode.included) {
    if (rootNode.status === 'error') {
      throw new Error(
        `Cannot run scoped clone: root "${rootObjectApiName}" could not be measured during ` +
          `discovery (${rootNode.errors[0] ?? 'unknown discovery error'}), and nothing was ` +
          `read or written. Run discovery again once the org answers for it; if it refuses ` +
          `again, the user the clone reads as may not read ${rootObjectApiName}: start from a ` +
          `record the user can read.`,
      );
    }
    throw new Error(
      `Cannot run scoped clone with root "${rootObjectApiName}" excluded: the clone starts ` +
        `from its record, and the records that point at it would be written without it. ` +
        `Include it again, or clone from a query instead of a record.`,
    );
  }
  if (rootIndex === 0) return nodes;
  const reordered = [...nodes];
  const [root] = reordered.splice(rootIndex, 1);
  reordered.unshift(root);
  return reordered;
}

/**
 * Topological sort of graph nodes so parents are processed before children.
 *
 * Uses Kahn's algorithm: nodes with no incoming edges are processed first,
 * then their outgoing edges are removed, revealing the next layer.
 * If cycles exist, remaining nodes are appended at the end.
 */
function topologicalSort(
  graph: ForgeGraph,
  graphEdges: readonly ForgeGraphEdge[],
): ForgeGraphNode[] {
  const nodeMap = new Map<string, ForgeGraphNode>();
  for (const node of graph.nodes) {
    nodeMap.set(node.objectApiName, node);
  }

  // Build in-degree map AND adjacency map in one O(E) pass. Adjacency
  // turns the inner edge scan from O(E) to O(out-degree), critical for
  // big graphs (50K-record clones with 350 SObjects).
  const inDegree = new Map<string, number>();
  const outgoing = new Map<string, string[]>();
  for (const node of graph.nodes) {
    inDegree.set(node.objectApiName, 0);
  }
  for (const edge of graphEdges) {
    if (inDegree.has(edge.targetObject)) {
      inDegree.set(edge.targetObject, (inDegree.get(edge.targetObject) ?? 0) + 1);
    }
    const list = outgoing.get(edge.sourceObject);
    if (list) list.push(edge.targetObject);
    else outgoing.set(edge.sourceObject, [edge.targetObject]);
  }

  // Start with nodes that have no incoming edges
  const queue: string[] = [];
  for (const [name, degree] of inDegree) {
    if (degree === 0) {
      queue.push(name);
    }
  }

  const sorted: ForgeGraphNode[] = [];
  const visited = new Set<string>();

  while (queue.length > 0) {
    const name = queue.shift()!;
    if (visited.has(name)) continue;
    visited.add(name);

    const node = nodeMap.get(name);
    if (node) {
      sorted.push(node);
    }

    // Remove outgoing edges via adjacency map (O(out-degree)).
    const targets = outgoing.get(name);
    if (targets) {
      for (const target of targets) {
        if (inDegree.has(target)) {
          const newDegree = (inDegree.get(target) ?? 1) - 1;
          inDegree.set(target, newDegree);
          if (newDegree === 0 && !visited.has(target)) {
            queue.push(target);
          }
        }
      }
    }
  }

  // Append any remaining nodes (cycles)
  for (const node of graph.nodes) {
    if (!visited.has(node.objectApiName)) {
      sorted.push(node);
    }
  }

  return sorted;
}

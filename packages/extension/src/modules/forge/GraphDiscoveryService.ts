import type {
  ForgeClassificationResult,
  ForgeTextsLikeNames,
  ForgeConfig,
  ForgeGraph,
  ForgeGraphNode,
  ForgeGraphEdge,
  NumberRoom,
  RunAnonymizationMode,
} from '@sandforge/shared';
import { assertSoqlIdentifier, sanitizeSoqlValue } from '../../core/common/soqlValidator.js';
import { personalFieldsOfMode } from '../dataops/everyPersonalField.js';
import { optOutsOf, personalFieldFactsOf } from './personalFieldFacts.js';
import { personalFieldsWithKeys } from './uniquePersonalFields.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { ARCHIVED_ACTIVITIES } from '../../core/removal/tableIds.js';
import { logger } from '../../logger.js';
import { isExcludedFromCopy } from './excludedObjects.js';
import { neverClonedRootKind, neverClonedRootWords } from './neverClonedRoot.js';
import { entryOf } from './objectNames.js';
import {
  forgeClassificationInMode,
  forgeNodeError,
  isInsertOnlyField,
  isRecordScoped,
  isRequiredLookup,
  isSettableField,
  orgAloneNames,
  soqlRootQuery,
} from '@sandforge/shared';
import { CONCURRENT_DESCRIBE_LIMIT } from './orgConcurrency.js';
import type { GlobalObject } from '../checkpoint/checkpointScope.js';
import type { CreateFacts } from './targetCreators.js';
import { discoverWholeOrg, refusedByTheOrg } from './WholeOrgDiscovery.js';
import { isMasterDetailLookup } from './masterDetail.js';
import { isCountedById, recordNotThere } from './recordNotThere.js';
import type { ForgeClassificationDeps } from './forgeClassification.js';
import type { TextsLikeNamesDeps } from './textsLikeNames.js';
import { readForgeClassification } from './forgeClassification.js';

/** Describe result for an object returned by the org connection. */
export interface ObjectDescribe {
  /** API name of the object. */
  name: string;
  /** The object's label in the org, when the describe kept it: the graph node's `label`. */
  label?: string;
  /** Fields on the object. */
  fields: FieldDescribe[];
  /** Child relationships where this object is the parent. */
  childRelationships: ChildRelationship[];
}

/** Describe result for a single field, with the digits one of numbers takes. */
export interface FieldDescribe extends NumberRoom {
  /** Field API name. */
  name: string;
  /** The field's label in the org, when the describe kept it. */
  label?: string;
  /** Salesforce field type (e.g. 'reference', 'string'). */
  type: string;
  /** Objects this field references (non-empty for lookups). */
  referenceTo: string[];
  /** Relationship name, if any. */
  relationshipName: string | null;
  /** Whether this is a master-detail relationship. */
  isMasterDetail: boolean;
  /**
   * Whether the field accepts null. `false` means the platform refuses a
   * record that does not carry it, which makes the object it points at a
   * dependency rather than a nicety. Optional so a caller that cannot say
   * keeps the previous behaviour: unknown is treated as nullable.
   */
  nillable?: boolean;
  /**
   * Whether an insert can set the field, and whether an update can. A lookup
   * neither can set is filled by the platform alone, and orders nothing: see
   * `isSettableField`. Optional, as `nillable` is: unknown reads as settable.
   */
  createable?: boolean;
  updateable?: boolean;
  /**
   * The org holds the picklist to its own values, the platform gives the
   * field a value when an insert leaves it out, and the compound field — an
   * address — the field is a part of. Read by Frozen's rules, which keep a
   * restricted picklist's value, but for a part of an address, and name the
   * required fields they leave empty. Optional: unknown reads as neither.
   */
  restrictedPicklist?: boolean;
  defaultedOnCreate?: boolean;
  compoundFieldName?: string;
  /**
   * The values the org lists for a picklist Frozen's rules may keep: of what
   * its records hold, those alone are the schema's own words. Optional:
   * absent of any other field.
   */
  picklistValues?: readonly string[];
  /**
   * The most characters a text field holds: Frozen holds a redacted text to
   * it. Optional: unknown reads as no bound.
   */
  length?: number;
  /**
   * Whether the field is an External ID, and whether the org holds its values
   * unique: keys a write may match on, which the detector is told of
   * (`personalFieldsWithKeys`). Optional: unknown reads as no key.
   */
  externalId?: boolean;
  unique?: boolean;
}

/** What the detector reads of a field: its name, its type, whether it is a key, a checkbox's label. */
export type DetectedField = Pick<
  FieldDescribe,
  'name' | 'type' | 'externalId' | 'unique' | 'label'
>;

/** Child relationship descriptor from the parent object describe. */
export interface ChildRelationship {
  /** API name of the child object. */
  childSObject: string;
  /** Field on the child object that holds the relationship. */
  field: string;
  /** Relationship name. */
  relationshipName: string;
  /** Whether deleting the parent cascades to the child. */
  isCascadeDelete: boolean;
}

/**
 * Dependencies for GraphDiscoveryService, injected at construction time.
 *
 * Every org call receives the discovery's abort signal. The service stops
 * waiting on a call as soon as the signal fires, whatever the dependency does
 * with it; a dependency uses it to avoid starting a request nobody will read.
 */
export interface GraphDiscoveryDeps {
  /** Describe a Salesforce object by API name. */
  describeObject: (
    orgId: string,
    objectApiName: string,
    signal?: AbortSignal,
  ) => Promise<ObjectDescribe>;
  /**
   * Count records matching a SOQL query. Asked to take every row (`all`), it
   * counts through the org's `queryAll`, which still answers for the
   * activities the org archived; the statement then says `IsDeleted = false`
   * itself, or the recycle bin is counted too.
   */
  queryCount: (
    orgId: string,
    soql: string,
    signal?: AbortSignal,
    options?: { all?: boolean },
  ) => Promise<number>;
  /** Detect PII fields from a list of field describes, told which are keys. */
  detectPII: (fields: ReadonlyArray<DetectedField>) => string[];
  /**
   * Describe all objects in the org: their key prefixes, which resolve the
   * object of a record id, and what the user may do with each, which a clone
   * of the whole org settles its objects by. A caller that knows only the
   * names and prefixes may give only those.
   */
  describeGlobal: (orgId: string, signal?: AbortSignal) => Promise<GlobalObject[]>;
  /**
   * The names the org's Tooling API serves, none when it cannot say: what a
   * clone of the whole org reads as metadata rather than data. Absent, none.
   */
  toolingObjects?: (orgId: string, signal?: AbortSignal) => Promise<string[]>;
  /**
   * The org's answer to `/limits/recordCount`, as it gave it: its own
   * approximation of how many records each object holds, which a clone of
   * the whole org keeps for an object it could not count in time. Absent,
   * never asked.
   */
  recordCounts?: (orgId: string, signal?: AbortSignal) => Promise<unknown>;
  /**
   * What the org says of who may be given Create on its objects
   * (`readCreateFacts`): what a clone of the whole org tells the objects of
   * the target no user can create by, from those its user may not. Absent,
   * or failing, the target says nothing of it.
   */
  createFacts?: (orgId: string) => Promise<CreateFacts>;
  /**
   * How the org classifies the fields of some objects in Setup
   * (`readOrgClassification`): what a run that anonymizes takes as personal
   * beside the detector's. Absent, the org's classification is never read.
   */
  readFieldClassification?: ForgeClassificationDeps['readFieldClassification'];
  /**
   * One page of a query of the source: what Review reads the texts of a run
   * that anonymizes with (`readTextsLikeNames`). Absent, they are not read.
   */
  queryRows?: TextsLikeNamesDeps['queryRows'];
}

/**
 * What a progress event reports:
 * - `resolving-root`: the root object is being looked up, nothing discovered yet;
 * - `object`: one more object was added to the graph;
 * - `cached`: a graph discovered earlier is served whole;
 * - `listing`, `counting`, `describing`: a clone of the whole org lists the
 *   objects of both orgs, counts the records of each it may take, then
 *   describes those that hold any (`WholeOrgDiscovery`).
 */
export type DiscoveryPhase =
  | 'resolving-root'
  | 'object'
  | 'cached'
  | 'listing'
  | 'counting'
  | 'describing';

/** Progress event emitted during graph discovery. */
export interface DiscoveryProgressEvent {
  /** What the event reports. */
  phase: DiscoveryPhase;
  /** API name of the object just discovered. Set on `object` events only. */
  objectApiName?: string;
  /** Total count of nodes discovered so far. */
  discoveredCount: number;
  /** Number of objects remaining in the BFS queue. */
  queueRemaining: number;
  /**
   * How many objects the phase goes through, where it knows: the objects a
   * clone of the whole org counts, then those it describes. `discoveredCount`
   * is then how many of them are done. Absent on a walk from a root, which
   * cannot know how far it will go.
   */
  total?: number;
}

/** Options for the discover method. */
export interface DiscoveryOptions {
  /** Signal to abort discovery early. */
  signal?: AbortSignal;
  /** Callback invoked after each node is discovered. */
  onProgress?: (event: DiscoveryProgressEvent) => void;
  /** Override the default max nodes cap (default: 50). */
  maxNodes?: number;
  /**
   * Walk no further than a record the source does not hold: for a caller that
   * takes no graph without it. Off, the graph is drawn around it all the same:
   * the records named beside it, a run taken up after it left and the other
   * dossiers of a dataset go by that graph.
   */
  stopWithoutRecord?: boolean;
}

/** Heuristic: estimated MB per record. */
export const MB_PER_RECORD = 0.001;
/** Heuristic: estimated seconds per record. */
export const SECONDS_PER_RECORD = 0.01;

/** Default maximum number of nodes to discover. */
export const DEFAULT_MAX_NODES = 50;

/** How many levels a discovery of depth `full` walks from its root. */
export const FULL_DEPTH = 5;

/**
 * How far past the node cap discovery may go to reach a required parent.
 *
 * The cap bounds how much work a discovery does, and it is right to bound
 * optional breadth: an object's children are a nicety, and fifty of them is
 * already more than a person reads. A parent behind a non-nullable lookup is
 * not optional — the child cannot be written without it, so leaving it out
 * buys nothing and costs the whole write. Run for real, an Opportunity's
 * fifty-odd child relationships filled the cap before discovery ever reached
 * `PricebookEntry`, and every line item was then refused with
 * `FIELD_INTEGRITY_EXCEPTION: must specify pricebook entry id`.
 *
 * So required parents raise the budget by one each, and this bounds how far
 * that can go: a graph still stops, it just stops after the things it needs
 * rather than before them.
 */
export const REQUIRED_PARENT_CEILING_FACTOR = 2;

/**
 * How many objects discovery may describe in all, empty tables included, per
 * place under the node cap.
 *
 * An empty table takes no place under the cap ({@link holdsAPlace}): a scoped
 * read reaches nothing through it, and run for real, a root's empty standard
 * children filled the cap of fifty before discovery met the custom child
 * holding forty rows under the record. Each of them still costs a describe
 * and a count, so this bounds them.
 */
const EXAMINED_CEILING_FACTOR = 4;

/**
 * Whether a node takes a place under the node cap: the root, an object
 * holding records, or one whose describe or count failed, or whose count got
 * no answer, whose size is not known. An empty table does not, and discovery
 * does not walk on from it.
 */
export function holdsAPlace(
  node: Pick<ForgeGraphNode, 'level' | 'recordCount' | 'status' | 'recordCountUnknown'>,
): boolean {
  return (
    node.level === 0 ||
    node.recordCount > 0 ||
    node.status === 'error' ||
    node.recordCountUnknown === true
  );
}

/**
 * The WHERE and LIMIT of a query that clones the records it chooses
 * (`queryScope: 'records'`), which its root is counted by; nothing for any
 * other config, or a query that names no object to read them from.
 */
function rootsQueryCounted(
  config: ForgeConfig,
): { where: string | null; limit: number | null } | undefined {
  if (!isRecordScoped(config) || config.inputMode !== 'soql') return undefined;
  const read = soqlRootQuery(config.soqlQuery ?? '');
  return read ? { where: read.where, limit: read.limit } : undefined;
}

/**
 * The count of an object's rows a walk asks the source: of the record a clone
 * starts from, by its id; of the records a query chooses to clone, the rows
 * its WHERE matches; of an object with a filter, the rows it matches — an
 * object is cloned through its filter, in SOQL mode the object after FROM;
 * of any other, its whole table.
 *
 * A clone from a record reads the root by its id alone, and counting its
 * whole table measured nothing the run reads: on a large org, the count of
 * every account ran past the panel's wait each time, and the run then refused
 * the record for a root discovery could not measure. A clone from a query's
 * records sends no filter of its WHERE: counted as a table, its root was
 * every record of the object.
 */
function countStatementOf(
  config: ForgeConfig,
  objectName: string,
  depth: number,
): { soql: string; options?: { all: true } } {
  const conditions: string[] = [];
  if (depth === 0 && isCountedById(config)) {
    conditions.push(`Id = '${sanitizeSoqlValue(config.recordId ?? '')}'`);
  }
  const roots = depth === 0 ? rootsQueryCounted(config) : undefined;
  if (roots?.where) conditions.push(`(${roots.where})`);
  const filter = entryOf(config.objectSoqlFilters, objectName);
  if (filter) conditions.push(`(${filter})`);
  // Counted as a run reads them, the activities the org archived with the
  // others: an account whose tasks are all archived was drawn with none.
  const all = ARCHIVED_ACTIVITIES.has(objectName);
  if (all) conditions.push('IsDeleted = false');
  return {
    soql: `SELECT COUNT() FROM ${assertSoqlIdentifier(objectName)}${
      conditions.length > 0 ? ` WHERE ${conditions.join(' AND ')}` : ''
    }`,
    ...(all ? { options: { all } } : {}),
  };
}

/**
 * Yield to the event loop. `setImmediate` is Node-only — fall back to
 * `setTimeout(0)` so the suite stays portable across jsdom / browser-like
 * environments that the webview tests may run in.
 */
export const yieldToEventLoop: () => Promise<void> =
  typeof setImmediate === 'function'
    ? () => new Promise<void>((resolve) => setImmediate(resolve))
    : () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** Raised inside the walk when the signal fires while an org call is pending. */
export class DiscoveryCancelled extends Error {
  constructor() {
    super('Discovery cancelled');
    this.name = 'DiscoveryCancelled';
  }
}

/**
 * Run one org call and settle as soon as either it answers or `signal` fires.
 *
 * jsforce gives no way to tear down a request it has sent, so a call that hangs
 * on a rate-limited org would otherwise hold the whole wave until its timeout.
 * The listener is attached before the call starts, so a cancel that lands while
 * the call is being issued is not missed. A call that answers after the cancel
 * is ignored; its rejection is still observed here, never left unhandled.
 */
export function untilCancelled<T>(
  call: () => Promise<T>,
  signal: AbortSignal | undefined,
): Promise<T> {
  if (!signal) return call();
  if (signal.aborted) return Promise.reject(new DiscoveryCancelled());
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(new DiscoveryCancelled());
    signal.addEventListener('abort', onAbort, { once: true });
    call().then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

/**
 * Whether a node says anything about its object's fields. A described object
 * always reports fields, so a node with none and no personal field named has
 * never been described: a node of the graph a starter template builds, which
 * skips discovery, or one whose describe failed. Nor has one that names only
 * what the source org's classification designates: Review reads it beside the
 * describes, and where it answered first, the rest of the object's personal
 * fields were written as the source holds them.
 */
export function knowsItsFields(node: ForgeGraphNode): boolean {
  return node.fieldCount > 0 || namesPersonalFields(node);
}

/**
 * Whether a node names a personal field of its object that a describe gave:
 * not one the source org's classification alone designates. A node that knows
 * how many fields its object has may name none: the object holds none, or a
 * run counted them for a graph whose personal fields were never read.
 */
export function namesPersonalFields(node: ForgeGraphNode): boolean {
  return node.piiFields.some((field) => !orgAloneNames(node, field));
}

/** The nodes whose fields nobody described yet, but those whose describe failed as the graph was discovered. */
export function nodesToDescribe(graph: Pick<ForgeGraph, 'nodes'>): ForgeGraphNode[] {
  return graph.nodes.filter((node) => !knowsItsFields(node) && node.status !== 'error');
}

/**
 * The edge typed as `isMasterDetailLookup` reads a pair, from the child's own
 * lookups and the parent's list of its children: master-detail only when a
 * lookup of the child names the parent alone, may not be left empty, and the
 * parent's delete cascades to it.
 *
 * The walk took either side's word for it, and the parent's list says the
 * cascade alone: an account's list says its delete takes its contacts, a
 * contact may be left without an account, and the pair read master-detail.
 * A run that then lost its accounts skipped every contact as rows that cannot
 * be written without one (`requiredParentsOf` in the executor). A child the
 * walk never described keeps no master-detail on the parent's word alone.
 *
 * @param described - Every describe the walk read, by object.
 */
export function masterDetailAsTheFieldsSay(
  edge: ForgeGraphEdge,
  described: ReadonlyMap<string, ObjectDescribe>,
): ForgeGraphEdge {
  if (edge.type !== 'master-detail') return edge;
  const naming = (described.get(edge.targetObject)?.fields ?? []).filter((field) =>
    field.referenceTo.includes(edge.sourceObject),
  );
  const relations = described.get(edge.sourceObject)?.childRelationships;
  return naming.some((field) => isMasterDetailLookup(edge.targetObject, field, relations))
    ? edge
    : { ...edge, type: 'lookup' };
}

/** The graph a discovery cancelled before its root was resolved hands back. */
export function emptyGraph(): ForgeGraph {
  return {
    nodes: [],
    edges: [],
    totalRecords: 0,
    estimatedSizeMB: 0,
    estimatedDurationSeconds: 0,
    truncated: false,
  };
}

/**
 * Service that discovers the Salesforce dependency graph for a Forge operation.
 *
 * Given a ForgeConfig (record ID or SOQL), performs BFS traversal of object
 * relationships to build a complete ForgeGraph with nodes, edges, and estimates.
 */
export class GraphDiscoveryService {
  private readonly deps: GraphDiscoveryDeps;

  /** @param deps - Injected dependencies for org interaction and PII detection. */
  constructor(deps: GraphDiscoveryDeps) {
    this.deps = deps;
  }

  /**
   * Discover the full dependency graph for the given Forge configuration.
   *
   * @param config - Forge configuration specifying input mode, depth, and source org.
   * @param options - Optional settings for abort, progress reporting, and node cap.
   * @returns The complete ForgeGraph with nodes, edges, and estimates.
   */
  async discover(config: ForgeConfig, options?: DiscoveryOptions): Promise<ForgeGraph> {
    // A clone of the whole org walks from no root: it lists every object of
    // both orgs, and the node cap does not apply.
    if (config.inputMode === 'org' || config.depth === 'all') {
      return discoverWholeOrg(this.deps, config, options);
    }
    const signal = options?.signal;
    if (signal?.aborted) return emptyGraph();
    // Emit a "resolving" event so the wizard never sits silent
    // during the initial describeGlobal round-trip (5-50 MB on big orgs,
    // can take 30-90s on a large org).
    options?.onProgress?.({
      phase: 'resolving-root',
      discoveredCount: 0,
      queueRemaining: 1,
    });
    // Breadcrumb the cold path. Profiling identified
    // resolveRootObject (which calls describeGlobal) as the source of
    // 30-90s freezes on big orgs. Logging Date.now() at entry/exit lets
    // us measure empirically whether the cache + timeout fix is effective
    // for the next user session.
    const t0 = Date.now();
    let rootObject: string;
    let rootDescribe: Promise<ObjectDescribe> | undefined;
    try {
      ({ name: rootObject, describe: rootDescribe } = await this.resolveRootObject(config, signal));
    } catch (e) {
      if (e instanceof DiscoveryCancelled) return emptyGraph();
      throw e;
    }
    // A record or a query of an object no clone writes — a profile — is no
    // root, as the command line refuses it before a row is read: walked
    // from, its run would insert one.
    const neverCloned = neverClonedRootWords(rootObject, { users: 'sandforge users' });
    if (neverCloned !== undefined) {
      throw new Error(`Discovery starts from ${rootObject}, and ${neverCloned}`);
    }
    const t1 = Date.now();
    if (t1 - t0 > 2_000) {
      logger.warn(
        `[forge-discover] resolveRootObject took ${t1 - t0}ms (cold path, consider verifying describeGlobal cache state)`,
      );
    }
    const maxDepth = this.resolveMaxDepth(config);
    const maxNodes = options?.maxNodes ?? DEFAULT_MAX_NODES;
    /**
     * The cap as it currently stands. It starts at `maxNodes` and rises by
     * one for each required parent admitted past it, never above the ceiling.
     */
    let nodeBudget = maxNodes;
    const nodeCeiling = maxNodes * REQUIRED_PARENT_CEILING_FACTOR;
    /**
     * Objects the cap turned away. They stay visited so the walk does not
     * revisit them for nothing, and a later required lookup can take one back.
     */
    const cappedOutObjects = new Set<string>();
    /**
     * The same objects, in the order they were met, each with its depth: a
     * place an empty table did not take goes to the first of them.
     */
    let waiting: Array<[string, number]> = [];
    const examinedCeiling = maxNodes * EXAMINED_CEILING_FACTOR;
    /** The nodes that take a place under the cap ({@link holdsAPlace}). */
    let placed = 0;
    /** The objects of the wave being read that are not yet nodes. */
    let unread = 0;

    const visitedObjects = new Set<string>();
    const nodes: ForgeGraphNode[] = [];
    const edgeMap = new Map<string, ForgeGraphEdge>();
    /** Every describe read, walked or not: what types a pair master-detail once both sides are known. */
    const described = new Map<string, ObjectDescribe>();
    /**
     * Whether one more object may be queued: every queued object may hold
     * records, so each counts as placed until its count says otherwise.
     */
    const hasRoom = (): boolean =>
      placed + unread + queue.length < nodeBudget &&
      nodes.length + unread + queue.length < examinedCeiling;
    const turnAway = (objectName: string, depth: number): void => {
      if (!cappedOutObjects.has(objectName)) waiting.push([objectName, depth]);
      cappedOutObjects.add(objectName);
    };
    const takeBack = (objectName: string): void => {
      if (!cappedOutObjects.delete(objectName)) return;
      waiting = waiting.filter(([name]) => name !== objectName);
    };

    /**
     * One edge per pair of objects: the first sighting, unless a later one is
     * master-detail over a lookup — and required when any sighting said so.
     *
     * A parent is usually described before its child, so the pair is first met
     * in the parent's list of its children, which cannot say whether the
     * child's field may be left empty. The child's own field, which can, comes
     * second, and first-come dropped it: in a real graph the opportunity's line
     * items, the quote's lines and the order's items all read as optional, and
     * the write order put a line before the record it cannot be written without.
     */
    /**
     * Per pair of objects, the child's fields that name the parent, each with
     * whether a row can be written with it set, and whether only an insert
     * can: unknown until the child's own describe says, which the parent's
     * list of its children cannot. A pair whose every field is known to be one
     * no write sets orders nothing; one with a field only an insert sets wants
     * its parent first (`insertOnly`).
     */
    const fieldsOfPair = new Map<
      string,
      Map<string, { settable: boolean | undefined; insertOnly: boolean | undefined }>
    >();
    /**
     * @param field - The child's field the sighting is of.
     * @param settable - Whether a row can be written with it set; unknown
     *   from the parent's list of its children.
     * @param insertOnly - Whether only an insert can set it; unknown from the
     *   parent's list of its children.
     */
    const addEdge = (
      e: ForgeGraphEdge,
      field: string,
      settable: boolean | undefined,
      insertOnly: boolean | undefined,
    ): void => {
      if (isExcludedFromCopy(e.sourceObject) || isExcludedFromCopy(e.targetObject)) return;
      if (e.sourceObject === e.targetObject) return;
      const key = `${e.sourceObject}|${e.targetObject}`;
      const fields =
        fieldsOfPair.get(key) ??
        new Map<string, { settable: boolean | undefined; insertOnly: boolean | undefined }>();
      if (settable !== undefined || !fields.has(field)) fields.set(field, { settable, insertOnly });
      fieldsOfPair.set(key, fields);
      const existing = edgeMap.get(key);
      if (!existing) {
        edgeMap.set(key, e);
        return;
      }
      const kept = e.type === 'master-detail' && existing.type === 'lookup' ? e : existing;
      const required = existing.required === true || e.required === true;
      edgeMap.set(key, required ? { ...kept, required } : kept);
    };

    /** Add the edge of a lookup of `child` at `parent`, and say whether no row goes without it. */
    const addLookup = (
      child: string,
      field: ObjectDescribe['fields'][number],
      parent: string,
    ): boolean => {
      // A lookup no insert or update can set — a person account's contact, a
      // quote's account — is the platform's to fill: the edge stays, for what
      // a scoped read reaches through it, and orders nothing (`settable`).
      // Nor is it one the record cannot be written without, whatever
      // `nillable` says: the record never carries it.
      const settable = isSettableField(field);
      // A lookup the platform will not let the record omit. The object behind
      // it has to be in the graph or the child cannot be written. Not always
      // what the describe says: a handful of standard objects are enforced in
      // the platform's own code and read as nullable — see
      // `platform-required-fields.ts`.
      const required = settable && isRequiredLookup(child, field.name, field.nillable);
      addEdge(
        {
          sourceObject: parent,
          targetObject: child,
          relationshipName: field.relationshipName ?? field.name,
          type: field.isMasterDetail ? 'master-detail' : 'lookup',
          required,
        },
        field.name,
        settable,
        // Written with the row or never: the second pass cannot fill it in,
        // so its parent goes first where nothing forces otherwise.
        isInsertOnlyField(field),
      );
      return required;
    };
    /** The fields of the objects at the last depth, described and not walked from. */
    const reachedLast = new Map<string, ObjectDescribe['fields']>();

    // BFS queue: [objectApiName, currentDepth]
    const queue: Array<[string, number]> = [[rootObject, 0]];
    visitedObjects.add(rootObject);

    // Drain the queue in waves fetched in parallel. Sequential await per node
    // was the root cause of the 2:30 freeze on a large org (50 nodes ×
    // ~1.5s/node ≈ 75s); a wave of CONCURRENT_DESCRIBE_LIMIT describe+queryCount
    // calls shaves ~6× off the wall-clock time.

    while (queue.length > 0) {
      if (signal?.aborted) {
        break;
      }

      // Yield to the event loop so VSCode's UI thread gets a chance to
      // paint between waves. Without this, even with parallel I/O, the
      // synchronous post-processing (build node, walk relations, push
      // queue, etc.) can starve the renderer for seconds → "window not
      // responding" dialog. Polyfill: setImmediate is Node-only;
      // tests under jsdom or browser-like environments fall back to
      // setTimeout(0) so the suite stays portable.
      await yieldToEventLoop();

      // Cap wave at the smaller of the concurrent-describe limit, remaining
      // headroom under maxNodes, and queue length. Without this, we
      // over-process and overshoot the user-supplied node cap.
      const remaining = nodeBudget - placed;
      if (remaining <= 0) break;
      const waveLimit = Math.min(CONCURRENT_DESCRIBE_LIMIT, remaining, queue.length);
      const wave = queue.splice(0, waveLimit);

      // Fetch describe + record count in parallel for every entry in the
      // wave. Per-call timeouts in the deps wrapper guarantee that one bad
      // jsforce call does not block the whole wave forever.
      // `describe: null` / `recordCount: -1` are the two failure sentinels:
      // an object we could not describe at all, and one we described but
      // could not count. Both still become nodes below — a graph that
      // silently omits them looks complete when it is not.
      // `cancelled` marks an object whose calls were still pending when the
      // signal fired: nothing is known about it, so it is left out.
      type WaveResult = {
        objectName: string;
        depth: number;
        describe: ObjectDescribe | null;
        recordCount: number;
        countError?: string;
        /** The org refused the count, rather than gave no answer in time (`refusedByTheOrg`). */
        countRefused?: boolean;
        describeError?: string;
        cancelled?: true;
      };
      // Each call settles on its own answer or on the signal, whichever comes
      // first, so a cancel does not wait for the slowest call of the wave.
      // Objects whose calls had both answered before the cancel keep their
      // results and are added below: the partial graph holds everything that
      // was actually learned.
      const waveResults: WaveResult[] = await Promise.all(
        wave.map(async ([objectName, depth]): Promise<WaveResult> => {
          let countError: string | undefined = undefined;
          let countRefused = false;
          const count = countStatementOf(config, objectName, depth);
          try {
            const [describe, recordCount] = await Promise.all([
              untilCancelled(
                () =>
                  (depth === 0 ? rootDescribe : undefined) ??
                  this.deps.describeObject(config.sourceOrgId, objectName, signal),
                signal,
              ),
              untilCancelled(
                () =>
                  count.options
                    ? this.deps.queryCount(config.sourceOrgId, count.soql, signal, count.options)
                    : this.deps.queryCount(config.sourceOrgId, count.soql, signal),
                signal,
              ).catch((e: unknown) => {
                if (e instanceof DiscoveryCancelled) throw e;
                countError = extractErrorMessage(e);
                countRefused = refusedByTheOrg(e);
                return -1;
              }),
            ]);
            return { objectName, depth, describe, recordCount, countError, countRefused };
          } catch (e) {
            if (e instanceof DiscoveryCancelled || signal?.aborted) {
              return { objectName, depth, describe: null, recordCount: -1, cancelled: true };
            }
            // Describe failed hard (timeout, FLS-blocked, non-queryable).
            // We know nothing about the object's shape, so it carries no
            // fields and no relations to walk — but it stays in the graph
            // as an error node so the user sees which branch we lost.
            return {
              objectName,
              depth,
              describe: null,
              recordCount: -1,
              describeError: extractErrorMessage(e),
            };
          }
        }),
      );

      // Sequentially process the results: build the node, walk relations,
      // enqueue children. A cancel stops the walk at the next wave boundary
      // (the check at the top of the loop); the objects of this wave that had
      // answered are still added.
      unread = waveResults.length;
      for (const r of waveResults) {
        unread--;
        if (r.cancelled) continue;
        const {
          objectName,
          depth,
          describe,
          recordCount,
          countError,
          countRefused,
          describeError,
        } = r;

        if (!describe) {
          nodes.push({
            objectApiName: objectName,
            recordCount: 0,
            fieldCount: 0,
            status: 'error',
            progress: 0,
            included: false,
            piiFields: [],
            anonymizeFields: [],
            level: depth,
            successCount: 0,
            failureCount: 0,
            errors: [forgeNodeError('describeUnavailable', describeError)],
            createableFieldCount: 0,
            estimatedSizeMB: 0,
            estimatedApiCalls: 0,
            batchStrategy: 'auto' as const,
          });
          placed++;
          options?.onProgress?.({
            phase: 'object',
            objectApiName: objectName,
            discoveredCount: nodes.length,
            queueRemaining: queue.length,
          });
          continue;
        }

        described.set(objectName, describe);
        // The org refused the count while the describe succeeded: keep the
        // object visible with its real shape, but excluded, in the org's
        // words — what it would not count, the run could not read either.
        // A count that got no answer in time leaves the object in, its count
        // unknown, as a clone of the whole org keeps one: the run reads what
        // its scope reaches, whatever a count said. Left out, a table of a
        // large org past the panel's wait took every row under the record
        // with it, and discovery again met the same wait.
        const countFailed = recordCount < 0;
        const notCounted = countFailed && countRefused !== true;
        const refused = countFailed && !notCounted;
        // The records a query chooses are no more than its LIMIT.
        const rootsLimit = depth === 0 ? rootsQueryCounted(config)?.limit : undefined;
        const effectiveCount = countFailed
          ? 0
          : typeof rootsLimit === 'number' && Number.isFinite(rootsLimit)
            ? Math.min(recordCount, rootsLimit)
            : recordCount;
        // The record a clone starts from stays in the run whatever its count
        // by id said: what the run reads of it says whether there is one. So
        // do the records a query chooses: none read, the run says so.
        const theRecord =
          depth === 0 && (isCountedById(config) || rootsQueryCounted(config) !== undefined);
        const piiFields = personalFieldsOfMode(
          (fields) => this.personalFields(fields),
          objectName,
          describe.fields,
          config.anonymizationMode,
        );
        const createableFieldCount = describe.fields.filter((f) => f.type !== 'id').length;
        const node: ForgeGraphNode = {
          objectApiName: objectName,
          ...(describe.label ? { label: describe.label } : {}),
          recordCount: effectiveCount,
          ...(notCounted ? { recordCountUnknown: true } : {}),
          fieldCount: describe.fields.length,
          status: refused ? 'error' : 'idle',
          progress: 0,
          included: refused
            ? false
            : notCounted || theRecord || !config.skipEmpty || effectiveCount > 0,
          piiFields,
          ...personalFieldFactsOf(objectName, piiFields, describe.fields),
          ...optOutsOf(describe.fields),
          anonymizeFields: config.anonymizePII ? piiFields : [],
          level: depth,
          successCount: 0,
          failureCount: 0,
          errors: refused ? [forgeNodeError('countUnavailable', countError)] : [],
          createableFieldCount,
          estimatedSizeMB: effectiveCount * MB_PER_RECORD,
          estimatedApiCalls: Math.ceil(effectiveCount / 200),
          batchStrategy: 'auto' as const,
        };
        nodes.push(node);
        // Nothing is reached through an empty table: no record of it is read,
        // so neither its children nor the parents its records name are needed.
        const placesIt = holdsAPlace(node);
        if (placesIt) placed++;
        const stopsHere =
          options?.stopWithoutRecord === true && !!recordNotThere(config, { nodes: [node] });

        if (depth >= maxDepth && placesIt && !stopsHere)
          reachedLast.set(objectName, describe.fields);
        if (depth < maxDepth && placesIt && !stopsHere) {
          for (const field of describe.fields) {
            if (field.referenceTo.length === 0) continue;
            for (const targetObject of field.referenceTo) {
              const required = addLookup(objectName, field, targetObject);
              // An object the cap turned away is still marked visited, so
              // without this it can never come back — and the first thing to
              // meet it is usually an optional child relationship, long
              // before the one lookup that cannot do without it. Run for
              // real, `Product2` was turned away that way and every price
              // book entry was then refused for want of a product.
              const turnedAwayEarlier = cappedOutObjects.has(targetObject);
              const firstSighting = !visitedObjects.has(targetObject);
              if (
                (firstSighting || (required && turnedAwayEarlier)) &&
                !isExcludedFromCopy(targetObject)
              ) {
                if (hasRoom()) {
                  visitedObjects.add(targetObject);
                  takeBack(targetObject);
                  // Ahead of the optional breadth already queued: reaching a
                  // dependency late is the same as not reaching it.
                  if (required) queue.unshift([targetObject, depth + 1]);
                  else queue.push([targetObject, depth + 1]);
                } else if (required && nodeBudget < nodeCeiling) {
                  visitedObjects.add(targetObject);
                  takeBack(targetObject);
                  nodeBudget++;
                  queue.unshift([targetObject, depth + 1]);
                } else {
                  visitedObjects.add(targetObject);
                  turnAway(targetObject, depth + 1);
                }
              }
            }
          }
          for (const child of describe.childRelationships) {
            addEdge(
              {
                sourceObject: objectName,
                targetObject: child.childSObject,
                relationshipName: child.relationshipName,
                type: child.isCascadeDelete ? 'master-detail' : 'lookup',
              },
              child.field,
              undefined,
              undefined,
            );
            if (
              !visitedObjects.has(child.childSObject) &&
              !isExcludedFromCopy(child.childSObject)
            ) {
              visitedObjects.add(child.childSObject);
              if (hasRoom()) {
                queue.push([child.childSObject, depth + 1]);
              } else {
                // Noted rather than forgotten: this is usually where an
                // object is first met, and a place an empty table leaves or
                // a required lookup later on is what takes it back.
                turnAway(child.childSObject, depth + 1);
              }
            }
          }
        }

        options?.onProgress?.({
          phase: 'object',
          objectApiName: objectName,
          discoveredCount: nodes.length,
          queueRemaining: queue.length,
        });
      }
      // The places the wave's empty tables did not take, to the objects
      // turned away first.
      while (waiting.length > 0 && hasRoom()) {
        const [objectName, depth] = waiting.shift()!;
        cappedOutObjects.delete(objectName);
        queue.push([objectName, depth]);
      }
    }

    // Which limit stopped it: said to be the cap, it read "26 objects (cap 50)"
    // of a walk whose empty tables had taken it to the most it examines.
    const truncated = waiting.length > 0;
    const examinedItsMost = placed < nodeBudget && nodes.length >= examinedCeiling;

    // What the lookups of the objects reached last say of the others the graph
    // holds, their describes read: a case's contact, a relation's contact. With
    // Contact left out of a clone one level deep, Review had no word of the
    // case that came without it, nor of the relation refused for want of it.
    // Known, and followed by no read: each clone reads what it read.
    const followed = new Set(edgeMap.keys());
    const inTheGraph = new Set(nodes.map((node) => node.objectApiName));
    for (const [child, fields] of reachedLast) {
      for (const field of fields) {
        for (const parent of field.referenceTo) {
          if (inTheGraph.has(parent)) addLookup(child, field, parent);
        }
      }
    }

    const totalRecords = nodes.reduce((sum, n) => sum + n.recordCount, 0);
    // A lookup no write sets is listed among the child's fields and, in the
    // parent's describe, among its children: a real sandbox lists a quote's
    // account and a task's account there. The pair is met from both sides,
    // and only the child's own field says no write sets it — or that only an
    // insert does.
    const edges = [...edgeMap].map(([key, edge]): ForgeGraphEdge => {
      const sightings = [...(fieldsOfPair.get(key)?.values() ?? [])];
      let marked = masterDetailAsTheFieldsSay(edge, described);
      if (sightings.length > 0 && sightings.every((s) => s.settable === false)) {
        marked = { ...marked, settable: false };
      }
      if (sightings.some((s) => s.insertOnly === true)) marked = { ...marked, insertOnly: true };
      if (!followed.has(key)) marked = { ...marked, followed: false };
      return marked;
    });

    return {
      nodes,
      edges,
      totalRecords,
      estimatedSizeMB: totalRecords * MB_PER_RECORD,
      estimatedDurationSeconds: totalRecords * SECONDS_PER_RECORD,
      truncated,
      ...(truncated && examinedItsMost ? { examined: nodes.length } : {}),
    };
  }

  /**
   * The personal fields of an object, as discovery names them on its node:
   * the detector is told which fields are keys, and the keys it sets aside are
   * named all the same (`personalFieldsWithKeys`), a run writing a unique one
   * a pseudonym of its own per value and an upsert's key as read.
   *
   * @param fields - The object's fields, by name and type, with whether each is a key.
   */
  personalFields(fields: ReadonlyArray<DetectedField>): string[] {
    return personalFieldsWithKeys(this.deps.detectPII, fields);
  }

  /**
   * How the source org classifies the fields of the objects a run writes, as
   * Review asks for it once the run anonymizes (`readForgeClassification`).
   *
   * @param sourceOrgId - The source org.
   * @param objectApiNames - The objects of the run.
   * @param mode - The run's mode, which says whether a checkbox is unticked
   *   (`forgeClassificationInMode`); absent, the read as it is, for the page to
   *   take in the mode it shows.
   * @param signal - Stops the reads still to start.
   * @returns Undefined when the session cannot read the classification.
   */
  async readClassification(
    sourceOrgId: string,
    objectApiNames: readonly string[],
    mode: RunAnonymizationMode | undefined,
    signal?: AbortSignal,
  ): Promise<ForgeClassificationResult | undefined> {
    const readFieldClassification = this.deps.readFieldClassification;
    if (readFieldClassification === undefined) return undefined;
    const read = await readForgeClassification(
      { describeObject: this.deps.describeObject, readFieldClassification },
      sourceOrgId,
      objectApiNames,
      signal,
    );
    return forgeClassificationInMode(read, mode);
  }

  /**
   * Which texts of the objects a run writes hold values that read as someone's
   * full name, as Review asks for it once the run anonymizes
   * (`readTextsLikeNames`). Undefined when the session reads no records.
   */
  async readTextsLikeNames(
    sourceOrgId: string,
    objectApiNames: readonly string[],
    signal?: AbortSignal,
  ): Promise<ForgeTextsLikeNames | undefined> {
    const { queryRows, describeObject } = this.deps;
    if (queryRows === undefined) return undefined;
    const { readTextsLikeNames } = await import('./textsLikeNames.js');
    return readTextsLikeNames({ describeObject, queryRows }, sourceOrgId, objectApiNames, signal);
  }

  /** Of some fields of an object, those the source holds nothing in on the records named (`fieldsEmptyIn`). */
  async readFieldsEmpty(
    sourceOrgId: string,
    objectApiName: string,
    fields: readonly string[],
    sourceIds: readonly string[],
  ): Promise<string[] | undefined> {
    const { queryRows } = this.deps;
    if (queryRows === undefined) return undefined;
    const { fieldsEmptyIn } = await import('./fieldsHoldingNothing.js');
    const query = async (soql: string) => {
      const { records } = await queryRows(sourceOrgId, soql);
      return { records: records as ReadonlyArray<Readonly<Record<string, unknown>>> };
    };
    return fieldsEmptyIn(query, objectApiName, fields, sourceIds);
  }

  /**
   * The graph with the personal fields of every node that knows none of its
   * fields read from the object's describe, and selected for anonymization
   * when the run anonymizes — as discovery does.
   *
   * A starter template builds its graph without discovery, so none of its
   * nodes named a personal field: its "Anonymize PII" toggle, on by default,
   * had nothing to act on, and Review said so with a count of zero. Only the
   * describes are read, not the counts: the card keeps saying the object has
   * not been measured. A node whose describe fails keeps what it had.
   *
   * @param graph - The graph Review is about to show.
   * @param config - The source org, and whether the run anonymizes.
   * @param signal - Stops the reads still to start.
   * @param notRead - Told each object whose describe fails: the graph alone
   *   does not tell it from one that holds no personal field.
   * @returns The graph itself when there was nothing to read or nothing found.
   */
  async readPersonalFields(
    graph: ForgeGraph,
    config: Pick<ForgeConfig, 'sourceOrgId' | 'anonymizePII' | 'anonymizationMode'>,
    signal?: AbortSignal,
    notRead?: (objectApiName: string) => void,
  ): Promise<ForgeGraph> {
    const unread = nodesToDescribe(graph);
    const found = new Map<
      string,
      Pick<ForgeGraphNode, 'fieldCount' | 'piiFields' | 'piiFieldFacts' | 'optOuts'>
    >();
    for (let i = 0; i < unread.length && !signal?.aborted; i += CONCURRENT_DESCRIBE_LIMIT) {
      await Promise.all(
        unread.slice(i, i + CONCURRENT_DESCRIBE_LIMIT).map(async (node) => {
          const { objectApiName } = node;
          try {
            const describe = await this.deps.describeObject(
              config.sourceOrgId,
              objectApiName,
              signal,
            );
            const piiFields = personalFieldsOfMode(
              (fields) => this.personalFields(fields),
              objectApiName,
              describe.fields,
              config.anonymizationMode,
            );
            const optOuts = optOutsOf(describe.fields);
            // An object a discovery measured says how many fields it has again.
            const fieldCount = node.createableFieldCount > 0 ? describe.fields.length : 0;
            if (piiFields.length > 0 || fieldCount > 0 || optOuts.optOuts) {
              const facts = personalFieldFactsOf(objectApiName, piiFields, describe.fields);
              found.set(objectApiName, { fieldCount, piiFields, ...facts, ...optOuts });
            }
          } catch (err: unknown) {
            logger.warn(
              `[forge] personal fields of ${objectApiName} not read: ${extractErrorMessage(err)}`,
            );
            notRead?.(objectApiName);
          }
        }),
      );
    }
    if (found.size === 0) return graph;
    return {
      ...graph,
      nodes: graph.nodes.map((node) => {
        const personal = found.get(node.objectApiName);
        if (!personal) return node;
        // Those the org classifies, read before, stay as the page holds them.
        const added = personal.piiFields.filter((field) => !node.piiFields.includes(field));
        return {
          ...node,
          ...personal,
          piiFields: [...node.piiFields, ...added],
          anonymizeFields: config.anonymizePII ? [...node.anonymizeFields, ...added] : [],
        };
      }),
    };
  }

  /**
   * Resolve the root object name from the config.
   * For record mode, uses describeGlobal to resolve object type from the record ID prefix.
   * For SOQL mode, parses the FROM clause, and names the object as the org's
   * describe does: a query may type it in any case, and the walk goes by the
   * names the org spells. Kept as typed, `FROM contact` was one more object
   * than the Contact its account lists, cloned twice, and `FROM account` one
   * no child names, cloned without any. The describe goes with the name, for
   * the walk not to ask it again; one that failed is the walk's to say.
   */
  private async resolveRootObject(
    config: ForgeConfig,
    signal: AbortSignal | undefined,
  ): Promise<{ name: string; describe?: Promise<ObjectDescribe> }> {
    if (config.inputMode === 'record' && config.recordId) {
      const prefix = config.recordId.substring(0, 3);
      const globalDesc = await untilCancelled(
        () => this.deps.describeGlobal(config.sourceOrgId, signal),
        signal,
      );
      const match = globalDesc.find((s) => s.keyPrefix === prefix);
      if (!match) {
        throw new Error(
          `No object found for record ID prefix "${prefix}". The ID may not belong to any accessible object in this org.`,
        );
      }
      return { name: match.name };
    }
    if (config.inputMode === 'soql' && config.soqlQuery) {
      const typed = parseObjectFromSOQL(config.soqlQuery);
      // Refused by the caller, which asks the org nothing of it.
      if (neverClonedRootKind(typed) !== undefined) return { name: typed };
      let describe: Promise<ObjectDescribe> | undefined;
      const named = await untilCancelled(async () => {
        describe = this.deps.describeObject(config.sourceOrgId, typed, signal);
        return describe.then(
          ({ name }) => name,
          () => typed,
        );
      }, signal);
      return { name: named.toLowerCase() === typed.toLowerCase() ? named : typed, describe };
    }
    throw new Error(
      `Cannot resolve root object for inputMode "${config.inputMode}". Provide a valid recordId (for "record" mode) or soqlQuery (for "soql" mode).`,
    );
  }

  /** Resolve the maximum BFS traversal depth from the config. */
  private resolveMaxDepth(config: ForgeConfig): number {
    switch (config.depth) {
      case 'direct':
        return 1;
      case 'full':
        return FULL_DEPTH;
      case 'custom':
        // Hard upper bound 10 — beyond this BFS hammers the org's API
        // governor limits without producing a usable graph (depth 10 of
        // a CRM org explodes into thousands of describes).
        return Math.max(1, Math.min(10, config.customDepth ?? 3));
      case 'all':
        // A clone of the whole org walks from no root: it lists every object
        // of the org instead, and never reaches the walk this depth bounds.
        throw new Error(
          'A clone of the whole org is discovered without a walk (WholeOrgDiscovery)',
        );
    }
  }
}

/**
 * Parse the object name from a SOQL query's FROM clause. Strips comments
 * and subqueries first so nested SELECTs and block comments don't trick
 * the parser into picking the wrong root. Validates via assertSoqlIdentifier
 * to block crafted SOQL injection from user-supplied queries.
 *
 * Subquery stripping iterates to a fixed point so deeply nested parens
 * (`SELECT … FROM (SELECT … FROM (SELECT … FROM Inner))`) are fully removed.
 * A single-pass `.replace(/\([^()]*\)/g, '')` only strips one nesting level
 * and leaves a stale `FROM Inner` that the parser would mistake for the root.
 * Bounded to 32 iterations (deeper than any realistic SOQL) to keep this O(L).
 */
function parseObjectFromSOQL(soql: string): string {
  let cleaned = soql.replace(/\/\*[\s\S]*?\*\//g, '').replace(/--[^\n]*/g, '');
  for (let i = 0; i < 32; i++) {
    const next = cleaned.replace(/\([^()]*\)/g, '');
    if (next === cleaned) break;
    cleaned = next;
  }
  const matched = /\bFROM\s+(\w+)/i.exec(cleaned);
  if (!matched) {
    throw new Error(
      'Could not parse object name from SOQL query. Ensure the query uses standard "SELECT ... FROM ObjectName" syntax.',
    );
  }
  return assertSoqlIdentifier(matched[1]);
}

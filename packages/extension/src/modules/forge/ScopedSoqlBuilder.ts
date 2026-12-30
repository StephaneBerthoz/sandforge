import type { ForgeGraphEdge, ForgeGraphNode } from '@sandforge/shared';
import { assertSoqlIdentifier, sanitizeSoqlValue } from '../../core/common/soqlValidator.js';
import { MAX_STATEMENT_URI_CHARS, firstColumns, uriLength } from '../../core/common/wideRead.js';
import type { RecordScopeCache } from './RecordScopeCache.js';
import { canNameAUserToo, type HeldOnceRead } from './stages/usersInLookups.js';

export { MAX_STATEMENT_URI_CHARS, uriLength };

/**
 * Field metadata required to scope a SOQL query against a parent set.
 * Subset of `FieldDescribeInfo` from describe APIs.
 */
export interface ScopableField {
  /** API name of the field (e.g. `AccountId`). */
  name: string;
  /** Field type — only `'reference'` participates in scope construction. */
  type: string;
  /** Objects this field references (one for monomorphic, many for polymorphic). */
  referenceTo: string[];
  /**
   * Whether the field accepts null. `false` means a row that does not carry
   * it cannot be written, which makes it worth filtering a read by.
   */
  nillable?: boolean;
}

/** How the SOQL was scoped to the record-graph closure. */
export type ScopeKind =
  /** Root record query (`WHERE Id = '<rootRecordId>'`), or the roots' (`WHERE Id IN (…)`). */
  | 'root'
  /** This object already has IDs in the cache (from earlier wave). */
  | 'self-cached'
  /** Scoped via foreign-key fields pointing to cached parents. */
  | 'parent-fk'
  /**
   * Both of the above, when the build asks for every edge: the IDs cached
   * for this object, then its rows whose foreign key points at a cached
   * parent.
   */
  | 'self-and-parent-fk'
  /** No scoping possible — the query was rewritten to return zero rows. */
  | 'unscoped';

/** Result returned by `ScopedSoqlBuilder.build`. */
export interface ScopedSoqlResult {
  /**
   * The SOQL to execute, in order. One statement unless the scope is too
   * large for a single query URI, in which case the Id lists are split across
   * several statements whose results the caller merges by `Id` (a row that
   * matches two FK clauses can come back from two statements).
   */
  statements: string[];
  /** True when a real scope restriction was applied (any kind except `unscoped`). */
  scoped: boolean;
  /** How the scope was determined. */
  scope: ScopeKind;
  /** Human-readable explanation — used by the recipe and progress logs. */
  reason: string;
  /** Parent objects whose IDs were used to build the WHERE. */
  parentObjectsUsed: string[];
  /** Number of distinct IDs referenced in the WHERE clause (0 for `unscoped`). */
  scopeIdCount: number;
  /**
   * How many of `statements`, from the first, read rows by the IDs rows
   * already read point at. The others read the root, or rows under a parent
   * in scope: rows the run reached from above.
   */
  byIdCount: number;
  /**
   * What the read holds back of the rows under a parent in scope, for a
   * required lookup at a record the run does not have: absent when no lookup
   * holds any. See `leftOutStatements`.
   */
  leftOut?: LeftOutRows;
  /**
   * The required lookups no statement narrows on, as a user's id beside those
   * in scope will do (`usersToo`): of the rows read under a parent, the ones
   * to keep are told once they came (`isHeldOnceRead`). Absent when none.
   */
  heldOnceRead?: HeldOnceRead[];
}

/** A required lookup a read holds the rows under a parent to. */
export interface HeldLookup extends InClause {
  /** The objects of the run the lookup names. */
  objects: string[];
  /** Whether it can name a user too, and the rows that do are left out (`usersToo` left off). */
  namesUsersToo?: true;
}

/** The rows under a parent in scope a read leaves out: those one of `held` names a record outside of. */
export interface LeftOutRows {
  /** The lookups at a parent in scope the rows are found under. */
  under: InClause[];
  /** The required lookups, each with the ids of its object's rows in scope. */
  held: HeldLookup[];
  /** The required lookups at the catalog, which leave out rows of their own. */
  catalog: InClause[];
}

/** Inputs to `ScopedSoqlBuilder.build`. */
export interface ScopedSoqlBuildOpts {
  /** The graph node we are about to query. */
  node: ForgeGraphNode;
  /** Field metadata for the node (subset suitable for scope detection). */
  fields: ScopableField[];
  /** Already filtered list of fields to include in the SELECT clause. */
  selectFields: string[];
  /** All edges from the discovery graph (parent→child convention). */
  edges: readonly ForgeGraphEdge[];
  /** Cache of IDs collected by previous waves. */
  cache: RecordScopeCache;
  /** API name of the root object (the one matching `recordId`). */
  rootObjectApiName: string;
  /** The original record ID supplied by the user. */
  rootRecordId?: string;
  /**
   * The records a query chose, as the run's roots: read by their ids, laid
   * over as many statements as fit a query URI, each row reached from above
   * as the one root is. Given, `rootRecordId` is not read.
   */
  rootRecordIds?: ReadonlySet<string>;
  /**
   * Optional extra WHERE-clause fragment appended via `AND (...)` after the
   * scope-derived clause. Used by per-object filters from `ForgeConfig`
   * (e.g. `Status = 'Open' AND CreatedDate > LAST_N_DAYS:30`). The fragment
   * is wrapped in parens so a top-level `OR` doesn't escape the AND scope.
   * Caller is responsible for length-bounding via Zod (see schema).
   */
  extraWhere?: string;
  /**
   * Read an object that has IDs cached through every edge that reaches it:
   * the rows those IDs name, and its rows under a cached parent. Left off, the
   * cached IDs alone decide the read and its foreign keys are not consulted.
   */
  everyEdge?: boolean;
  /**
   * The objects whose records this run reads, or otherwise holds a target
   * record for: the included nodes of its graph. Only a required lookup at
   * one of them narrows a read. Left off, none does.
   */
  readObjects?: ReadonlySet<string>;
  /**
   * The required lookups whose record the run reads by its id when no read
   * took it (`stages/ParentsBrought.ts`): they do not narrow the rows under
   * the root itself. Those are the rows the user asked for: held to the
   * contacts met so far, a deal lost the role of a contact of another
   * account, without an error. Rows under any other parent are still held to
   * them: a contact of the account cloned has roles on the deals of others.
   * Left off, none is.
   */
  broughtBy?: ReadonlySet<string>;
  /**
   * Objects every record that points at them shares: price books, products
   * and their prices, and the categories products are assigned to with their
   * catalogs. Left off, none is.
   *
   * A row of one brings the rows under it only when the run reached it from
   * above — the root, or a row read under a parent in scope
   * (`RecordScopeCache.addReached`). One the run only met through a lookup is
   * read so that what points at it can be written, and brings nothing: an
   * opportunity's price book is also the book of every other sale priced
   * from it. Read as any parent in scope is, it brought its every price, and
   * the products of all of them, into the clone of one opportunity.
   *
   * And a required lookup at one of them whose read is still to come does not
   * narrow a read. That read takes the rows the lookup names, so there is
   * nothing to hold the row to yet — and what the run had named of it so far
   * would drop a quote line whose price no line read before had named.
   */
  catalog?: ReadonlySet<string>;
  /**
   * Every parent brings the rows under it as a row of the catalog does: only
   * the rows the run reached from above — the root, or a row read under a
   * parent in scope (`RecordScopeCache.addReached`). A row read because a row
   * read before names it — the account a case names, the territory its
   * appointment is booked in — is read so that what points at it can be
   * written, and brings none of its other children. Left off, a parent in
   * scope brings every row under it, however it was reached.
   *
   * The required parents a row is held to are not touched: they narrow a read
   * as they did (see `readObjects`).
   */
  fromAboveOnly?: boolean;
  /**
   * The root's object is read a second time, for the rows of it the records
   * read since name: by the IDs cached for it, the root's among them, rather
   * than by the root's ID alone. By ID only, as the root is: no row of the
   * object is read under a parent. Ignored for any other object.
   */
  rootReadAgain?: boolean;
  /**
   * Read only the rows under these parents in scope: none by the ids cached
   * for the object, none under another parent. A node read already is read
   * again so under a parent whose rows came after it.
   */
  under?: ReadonlySet<string>;
  /**
   * The run finds the users its rows name again in the target (`owners:
   * same`): a row under a parent in scope that names one, in a required lookup
   * that can name a record of the run too, is read. SOQL tells no id by its
   * first characters, so such a lookup narrows no statement and the rows are
   * held to it once read (`heldOnceRead`). Left off, a row is held to the
   * records of the run alone, as it cannot be written for a user.
   */
  usersToo?: boolean;
  /**
   * The required lookups held to the rows the reads of their object took, once
   * it is read, be that none (`lookupsHeldToTheRead`): the run brings no other
   * record of it for the rows that name one. Any other lookup is held to every
   * id met of its object, and holds no row where none was met: the record such
   * a row names is read by its id.
   *
   * Left alone too, the relations of an account whose contacts the filter on
   * contacts all kept out were read, and sent without their contact.
   */
  heldToTheRead?: ReadonlySet<string>;
}

/**
 * Default zero-result clause appended when no scoping path is available.
 * Using a literal NULL comparison avoids accidentally pulling unrelated rows
 * while still returning a valid SOQL query.
 */
const ZERO_RESULT_WHERE = 'Id = NULL';

/**
 * Builds a SOQL query restricted to the transitive closure of the root record.
 *
 * For each node in the topologically sorted graph, the builder picks one of
 * three strategies in order of preference:
 *
 *   1. **root**        — the node *is* the root record → `WHERE Id = ?`.
 *   2. **self-cached** — the cache already contains IDs for this node (the
 *                        executor seeded them via lookup-field extraction in
 *                        an earlier wave) → `WHERE Id IN (...)`.
 *   3. **parent-fk**   — the node has at least one reference field pointing
 *                        at a parent whose IDs are in the cache → `WHERE
 *                        FK1 IN (...) OR FK2 IN (...)`.
 *
 * With `everyEdge`, 2 and 3 are not alternatives: a node with cached IDs is
 * read through its reference fields as well, and the statements of both come
 * back, those by ID first. The root's object, read again (`rootReadAgain`),
 * is read by its cached IDs alone.
 *
 * If none of the above applies, the query is rewritten to return zero rows
 * (`Id = NULL`) and the result is flagged `scoped: false` so the executor
 * can decide whether to skip the node entirely.
 */
/**
 * The verdict for a node that is neither the root nor reachable from anything
 * read so far.
 *
 * It is not a permanent answer: a node can be an ancestor whose IDs only
 * become known once a descendant has been read, so the executor defers a node
 * with this verdict and asks again at the end of the pass. Named rather than
 * matched as a string so the two files cannot drift apart.
 */
export const UNSCOPED_NO_PARENT_REASON = 'no parent in cache and not the root';

export class ScopedSoqlBuilder {
  /** Build a scope-aware SOQL query for one graph node. */
  build(opts: ScopedSoqlBuildOpts): ScopedSoqlResult {
    const result = this.buildMeasured(opts);
    return {
      ...result,
      statements: withSelect(result.statements, opts.node.objectApiName, opts.selectFields),
    };
  }

  /**
   * {@link build}, its statements naming the first group of columns a read
   * of the object sends (`firstColumns`): what their WHERE is measured
   * against. {@link withSelect} then names every field in them again.
   */
  private buildMeasured(opts: ScopedSoqlBuildOpts): ScopedSoqlResult {
    const objectName = assertSoqlIdentifier(opts.node.objectApiName);
    const select = formatSelect(firstColumns(opts.selectFields));
    const extraSuffix = opts.extraWhere ? ` AND (${opts.extraWhere})` : '';
    const reasonSuffix = opts.extraWhere ? ' + extra filter' : '';
    const prefix = `SELECT ${select} FROM ${objectName} WHERE `;

    const root = opts.node.objectApiName === opts.rootObjectApiName && !opts.under;
    if (root && !(opts.rootReadAgain && opts.cache.has(opts.node.objectApiName))) {
      // The records a query chose: by their ids, none of the statements read
      // by an id a row read before names — each root is reached from above,
      // and brings the rows under it as the one root of a clone does.
      if (opts.rootRecordIds !== undefined) {
        return {
          statements: packInClauses(
            { prefix, suffix: extraSuffix, wrap: false, objectApiName: opts.node.objectApiName },
            [{ field: 'Id', ids: opts.rootRecordIds }],
          ),
          scoped: opts.rootRecordIds.size > 0,
          scope: 'root',
          reason: `${opts.rootRecordIds.size} root records${reasonSuffix}`,
          parentObjectsUsed: [opts.rootObjectApiName],
          scopeIdCount: opts.rootRecordIds.size,
          byIdCount: 0,
        };
      }
      const escapedId = sanitizeSoqlValue(opts.rootRecordId ?? '');
      return {
        statements: [`${prefix}Id = '${escapedId}'${extraSuffix}`],
        scoped: true,
        scope: 'root',
        reason: `root record${reasonSuffix}`,
        parentObjectsUsed: [opts.rootObjectApiName],
        scopeIdCount: 1,
        byIdCount: 0,
      };
    }

    const ownIds = opts.under ? undefined : opts.cache.get(opts.node.objectApiName);
    const ownCount = ownIds?.size ?? 0;
    const ownStatements =
      ownIds && ownCount > 0
        ? packInClauses(
            { prefix, suffix: extraSuffix, wrap: false, objectApiName: opts.node.objectApiName },
            [{ field: 'Id', ids: ownIds }],
          )
        : [];
    const ownReason = `${ownCount} ID(s) cached from earlier wave`;
    const selfCached: ScopedSoqlResult = {
      statements: ownStatements,
      scoped: true,
      scope: 'self-cached',
      reason: `${ownReason}${reasonSuffix}`,
      parentObjectsUsed: [],
      scopeIdCount: ownCount,
      byIdCount: ownStatements.length,
    };
    if (ownCount > 0 && (!opts.everyEdge || root)) return selfCached;

    const fkClauses: InClause[] = [];
    /** Of `fkClauses`, those at the root's object: the rows under the root itself. */
    const underTheRoot = new Set<InClause>();
    const parentObjectsUsed: string[] = [];
    let totalScopeIds = 0;

    for (const edge of opts.edges) {
      // Nor does one discovery did not follow: a case of another account, named
      // by a contact of the one cloned, is not of the clone.
      if (edge.targetObject !== opts.node.objectApiName || edge.followed === false) continue;
      if (opts.under && !opts.under.has(edge.sourceObject)) continue;
      // A lookup from an object to itself (`ParentId`, `ReportsToId`) brings
      // nothing: discovery keeps no such edge, and read under this node's own
      // cached IDs it would take one level of a hierarchy — a key contact's
      // reports, and not theirs.
      if (edge.sourceObject === edge.targetObject) continue;
      // The parent's scope, not every ID met for it: one met after the parent
      // was read names a row no read fetches, and its children are not ours.
      // Of a catalog parent, only the rows the run reached from above; of
      // every parent, with `fromAboveOnly`.
      const parentIds =
        opts.fromAboveOnly || opts.catalog?.has(edge.sourceObject)
          ? opts.cache.reachedOf(edge.sourceObject)
          : opts.cache.scopeOf(edge.sourceObject);
      if (!parentIds || parentIds.size === 0) continue;

      const fkFields = opts.fields.filter(
        (f) => f.type === 'reference' && f.referenceTo.includes(edge.sourceObject),
      );
      if (fkFields.length === 0) continue;

      const taken = opts.cache.takenOf(edge.sourceObject);
      for (const fk of fkFields) {
        // Under a record its read did not get back, a row held to those it did is held out.
        const ids =
          taken && opts.heldToTheRead?.has(fk.name)
            ? new Set([...parentIds].filter((id) => taken.has(id)))
            : parentIds;
        if (ids.size === 0) continue;
        const clause = { field: assertSoqlIdentifier(fk.name), ids };
        fkClauses.push(clause);
        if (edge.sourceObject === opts.rootObjectApiName) underTheRoot.add(clause);
      }
      if (!parentObjectsUsed.includes(edge.sourceObject)) {
        parentObjectsUsed.push(edge.sourceObject);
        totalScopeIds += parentIds.size;
      }
    }

    /**
     * Rows the write is bound to refuse are not worth reading.
     *
     * Scope is an OR across the parents in hand, which is right for finding
     * the closure and wrong for what comes of it: a price book entry reached
     * through its product satisfies the OR while belonging to a price book
     * nothing in this run will create. Run for real, that is what came back —
     * entries whose required `Pricebook2Id` pointed outside the graph, read,
     * carried all the way to the insert and refused there.
     *
     * So each lookup the platform will not let the row omit, whose target
     * this run reads, is required to land inside what the run has of it.
     * A target with nothing cached is left alone, unless it was read and the
     * run brings no other record of it (`heldToTheRead`): there is nothing to
     * restrict against, and the record a row names is read by its id.
     * Only the rows found through a parent are narrowed — the root must be
     * read whatever it points at, and cached ids came from a row that was
     * read, which needs the row they name whatever that row points at.
     *
     * A target the run never reads says nothing about which rows belong to
     * the clone, even though every lookup at it caches the ids it meets.
     * `OwnerId`, `CreatedById` and `LastModifiedById` are required lookups at
     * a `User`: held to the users the rows read before happened to name, a
     * contact created by anyone else was left out of the clone, without an
     * error.
     *
     * A catalog object whose read is still to come holds nothing back either:
     * it is read by the ids the rows name, this row's among them (see
     * `catalog`). Once read, it holds the row to the rows the run took of it,
     * and not to an id a row read since has named, which no read takes. With
     * no price book to read, the run takes the standard book alone, matched in
     * the target: held to every book the rows had named, a product's clone
     * read its prices in the books of the deals it was sold in — books it does
     * not clone — and each was refused for want of its book.
     */
    const requiredTerms: InClause[] = [];
    const heldOnceRead: HeldOnceRead[] = [];
    const held: HeldLookup[] = [];
    const heldAtTheCatalog: InClause[] = [];
    for (const field of opts.fields) {
      if (field.type !== 'reference' || field.nillable !== false) continue;
      const targets = field.referenceTo.filter((target) => opts.readObjects?.has(target));
      // Held to the rows read of its objects, each read: to none, when that is none.
      const toTheRead =
        opts.heldToTheRead?.has(field.name) === true &&
        targets.length > 0 &&
        targets.every((target) => opts.cache.isRead(target));
      const ids = new Set<string>();
      for (const target of targets) {
        const catalogTarget = opts.catalog?.has(target) === true;
        if (catalogTarget && !opts.cache.isRead(target)) continue;
        const held = catalogTarget
          ? opts.cache.scopeOf(target)
          : toTheRead
            ? opts.cache.takenOf(target)
            : opts.cache.get(target);
        if (held) for (const id of held) ids.add(id);
      }
      if (ids.size === 0 && !toTheRead) continue;
      const term = { field: assertSoqlIdentifier(field.name), ids };
      const canNameUsers = canNameAUserToo(field.referenceTo);
      if (canNameUsers && opts.usersToo) heldOnceRead.push(term);
      else requiredTerms.push(term);
      const objects = field.referenceTo.filter(
        (target) => opts.readObjects?.has(target) && !opts.catalog?.has(target),
      );
      if (objects.length === 0) heldAtTheCatalog.push(term);
      else {
        const inScope = objects.flatMap((object) => [
          ...((toTheRead ? opts.cache.takenOf(object) : opts.cache.scopeOf(object)) ?? []),
        ]);
        held.push({
          field: term.field,
          ids: new Set(inScope),
          objects,
          ...(canNameUsers && !opts.usersToo ? { namesUsersToo: true as const } : {}),
        });
      }
    }
    const requiredReason =
      requiredTerms.length + heldOnceRead.length > 0 ? ' + required parents in scope' : '';

    if (fkClauses.length === 0) {
      if (ownCount > 0) return selfCached;
      return {
        statements: [`${prefix}${ZERO_RESULT_WHERE}`],
        scoped: false,
        scope: 'unscoped',
        reason: UNSCOPED_NO_PARENT_REASON,
        parentObjectsUsed: [],
        scopeIdCount: 0,
        byIdCount: 1,
      };
    }

    const fkStatements = statementsUnderParents(
      { prefix, extraSuffix, objectApiName: opts.node.objectApiName },
      fkClauses,
      requiredTerms,
      { underTheRoot, broughtBy: opts.broughtBy },
    );
    const leftOut = leftOutOf(fkClauses, held, heldAtTheCatalog, {
      underTheRoot,
      broughtBy: opts.broughtBy,
    });
    const viaReason = `via ${parentObjectsUsed.join(', ')}${reasonSuffix}${requiredReason}`;
    if (ownCount === 0) {
      // Every row held out: one statement that selects none, for its read to be over.
      const none = requiredTerms.find((term) => term.ids.size === 0);
      return {
        statements:
          fkStatements.length > 0 || !none ? fkStatements : [`${prefix}${none.field} = null`],
        scoped: true,
        scope: 'parent-fk',
        reason: viaReason,
        parentObjectsUsed,
        scopeIdCount: totalScopeIds,
        byIdCount: 0,
        ...(leftOut ? { leftOut } : {}),
        ...(heldOnceRead.length > 0 ? { heldOnceRead } : {}),
      };
    }

    /**
     * An object reached both ways is read both ways.
     *
     * Its cached ids are the rows something already read points at; its
     * foreign keys find its rows under the parents in scope. Either alone
     * misses rows: an account's lookup to a contact made Contact a cached
     * object, and run against a sandbox the clone took the one contact the
     * account named and left out its sibling, whose `AccountId` was the root.
     *
     * Kept as two sets of statements rather than one OR: the rows named by id
     * are not narrowed to the required parents in scope, and under a
     * per-object cap they are read first, so the rows already read find what
     * they point at. A row both sets return is kept once — the caller merges
     * the statements by `Id`.
     */
    return {
      statements: [...ownStatements, ...fkStatements],
      scoped: true,
      scope: 'self-and-parent-fk',
      reason: `${ownReason}, and ${viaReason}`,
      parentObjectsUsed,
      scopeIdCount: ownCount + totalScopeIds,
      byIdCount: ownStatements.length,
      ...(leftOut ? { leftOut } : {}),
      ...(heldOnceRead.length > 0 ? { heldOnceRead } : {}),
    };
  }

  /**
   * Rows of an object whose two lookups both land among the ids given: the
   * rows that join two sets of records the run holds.
   *
   * The ids of `split` are laid over as many statements as fit a query URI;
   * those of `whole` are carried by every statement, so `whole` has to be
   * the short list — a handful of selling models against the products.
   */
  buildJoining(opts: JoiningOpts): string[] {
    const objectName = assertSoqlIdentifier(opts.objectApiName);
    const select = formatSelect(firstColumns(opts.selectFields));
    const prefix = `SELECT ${select} FROM ${objectName} WHERE `;
    const extraSuffix = opts.extraWhere ? ` AND (${opts.extraWhere})` : '';
    return withSelect(
      narrowedStatements(
        { prefix, extraSuffix, objectApiName: opts.objectApiName },
        [{ field: assertSoqlIdentifier(opts.split.field), ids: opts.split.ids }],
        [{ field: assertSoqlIdentifier(opts.whole.field), ids: opts.whole.ids }],
      ),
      opts.objectApiName,
      opts.selectFields,
    );
  }

  /**
   * Rows of an object by their ids, laid over as many statements as fit a
   * query URI: the statements a scope's own ids are read with. No statement
   * when there is no id.
   */
  buildById(opts: ByIdOpts): string[] {
    const objectName = assertSoqlIdentifier(opts.objectApiName);
    return withSelect(
      packInClauses(
        {
          prefix: `SELECT ${formatSelect(firstColumns(opts.selectFields))} FROM ${objectName} WHERE `,
          suffix: opts.extraWhere ? ` AND (${opts.extraWhere})` : '',
          wrap: false,
          objectApiName: opts.objectApiName,
        },
        [{ field: 'Id', ids: opts.ids }],
      ),
      opts.objectApiName,
      opts.selectFields,
    );
  }
}

/** A select list, its every name checked; `Id` for none. */
function formatSelect(selectFields: readonly string[]): string {
  if (selectFields.length === 0) return 'Id';
  return selectFields.map((f) => assertSoqlIdentifier(f)).join(', ');
}

/**
 * `statements`, built naming the first group of columns of `selectFields`,
 * naming them all again.
 *
 * A statement travels in the request URI, so its WHERE is measured against
 * what the read sends: a statement whose fields do not fit one query is read
 * in column groups (`readColumnsApart`), its WHERE carried by the first, the
 * others read by the ids it returns. Measured against every field, an object
 * of hundreds of fields left no room for a single id, and its read was
 * refused before a row was read, telling the user to exclude fields it went
 * on reading all the same. A select list that fits is its own first group:
 * the statements are the ones built.
 */
function withSelect(
  statements: readonly string[],
  objectApiName: string,
  selectFields: readonly string[],
): string[] {
  const object = assertSoqlIdentifier(objectApiName);
  const measured = `SELECT ${formatSelect(firstColumns(selectFields))} FROM ${object} `;
  const written = `SELECT ${formatSelect(selectFields)} FROM ${object} `;
  if (measured === written) return [...statements];
  return statements.map((soql) =>
    soql.startsWith(measured) ? written + soql.slice(measured.length) : soql,
  );
}

/** Inputs to {@link ScopedSoqlBuilder.buildJoining}. */
export interface JoiningOpts {
  /** The object read. */
  objectApiName: string;
  /** Fields of the SELECT clause. */
  selectFields: string[];
  /** The lookup whose ids are split over statements, and the ids. */
  split: { field: string; ids: ReadonlySet<string> };
  /** The lookup every statement carries whole, and the ids. */
  whole: { field: string; ids: ReadonlySet<string> };
  /** Extra WHERE fragment, appended as `AND (...)` as in {@link ScopedSoqlBuildOpts}. */
  extraWhere?: string;
}

/** Inputs to {@link ScopedSoqlBuilder.buildById}. */
export interface ByIdOpts {
  /** The object read. */
  objectApiName: string;
  /** Fields of the SELECT clause. */
  selectFields: string[];
  /** The ids of the rows read. */
  ids: ReadonlySet<string>;
  /** Extra WHERE fragment, appended as `AND (...)` as in {@link ScopedSoqlBuildOpts}. */
  extraWhere?: string;
}

/**
 * Most Ids one statement carries even when the URI would take more. Keeps a
 * single statement's result set, and the cost of retrying it, modest.
 */
export const MAX_IDS_PER_STATEMENT = 500;

/** One `field IN (...)` term of a scoped WHERE clause. */
export interface InClause {
  /** Validated API name of the filtered field. */
  field: string;
  /** Ids the field is matched against. */
  ids: ReadonlySet<string>;
}

/** The fixed parts of every statement {@link packInClauses} emits. */
interface StatementFrame {
  /** `SELECT ... FROM ... WHERE `. */
  prefix: string;
  /** ` AND (extraWhere)`, or empty. */
  suffix: string;
  /** Parenthesise the OR-joined clauses so the suffix's AND binds to all of them. */
  wrap: boolean;
  /** Named in the error when not even one Id fits. */
  objectApiName: string;
}

/** What every statement of one read carries around the clauses it is given. */
interface NarrowedFrame {
  /** `SELECT ... FROM ... WHERE `. */
  prefix: string;
  /** ` AND (extraWhere)`, or empty. */
  extraSuffix: string;
  /** Named in the error when not even one Id fits. */
  objectApiName: string;
}

/** ` AND (field IN (...))` for one narrowing term. */
function narrowingTerm(term: InClause, ids: Iterable<string>): string {
  const values = [...ids].map((id) => `'${sanitizeSoqlValue(id)}'`).join(', ');
  return ` AND (${term.field} IN (${values}))`;
}

/**
 * `field NOT IN (...)` for one lookup held to its ids. Held to none, every row
 * that names a record names one outside: Salesforce refuses `NOT IN ()`.
 */
function notInTerm(term: InClause): string {
  if (term.ids.size === 0) return `${term.field} != null`;
  return inTerm(term, 'NOT IN');
}

/** `field IN (...)` for one lookup, among its ids. */
function inTerm(term: InClause, operator: 'IN' | 'NOT IN' = 'IN'): string {
  const values = [...term.ids].map((id) => `'${sanitizeSoqlValue(id)}'`).join(', ');
  return `${term.field} ${operator} (${values})`;
}

/** Whether every row `clause` selects is one `narrowing` holds already: the same field, among its ids. */
function implies(clause: InClause, narrowing: InClause): boolean {
  if (clause.field !== narrowing.field) return false;
  for (const id of clause.ids) if (!narrowing.ids.has(id)) return false;
  return true;
}

/**
 * The lists `term`'s ids are cut into, so that none takes more than `budget`
 * characters of a query URI once written as a narrowing term.
 *
 * @throws Error when not even one id fits the budget.
 */
function narrowingLists(term: InClause, budget: number, objectApiName: string): string[][] {
  const frame = uriLength(narrowingTerm(term, []));
  const separator = uriLength(', ');
  const lists: string[][] = [];
  let list: string[] = [];
  let length = frame;
  for (const id of term.ids) {
    const value = uriLength(`'${sanitizeSoqlValue(id)}'`);
    if (list.length > 0 && length + separator + value > budget) {
      lists.push(list);
      list = [];
      length = frame;
    }
    if (list.length === 0 && frame + value > budget) throw noRoomLeft(objectApiName);
    length += (list.length > 0 ? separator : 0) + value;
    list.push(id);
  }
  if (list.length > 0) lists.push(list);
  return lists;
}

/** Every combination of one list per term, written as the narrowing suffix of a statement. */
function narrowingSuffixes(
  terms: readonly InClause[],
  budget: number,
  objectApiName: string,
): string[] {
  let suffixes = [''];
  for (const term of terms) {
    const lists = narrowingLists(term, budget / terms.length, objectApiName);
    suffixes = suffixes.flatMap((suffix) =>
      lists.map((list) => suffix + narrowingTerm(term, list)),
    );
  }
  return suffixes;
}

/**
 * The statements that read the rows `clauses` select — OR-joined — whose
 * `narrowing` lookups — AND-joined — all land among their ids, each within
 * the URI budget.
 *
 * A narrowing written whole into every statement took the room the clauses
 * were to be split into, and past some five hundred parent ids it took more
 * than a query URI holds: the read threw before a single row was read, blaming
 * the field list. Where the narrowing fits in half the room a statement
 * leaves, it is still carried whole, as it always was. Past that, a clause on
 * the narrowed field itself, whose ids all lie among the narrowing's, already
 * holds its rows to it and is read without it — an order's items read under
 * the orders in scope need no second list of the same orders. What the other
 * clauses still need is cut into lists that fit, and they are read under each
 * combination of those lists. The rows are those of the single statement that
 * no URI could carry; a row two statements return is kept once by the caller.
 * None where a lookup of `narrowing` has no id to land among.
 *
 * @throws Error when the fixed part of a statement leaves no room for a
 *   single Id — measured against its first group of columns, only a filter
 *   of the object's could get there.
 */
function narrowedStatements(
  frame: NarrowedFrame,
  clauses: readonly InClause[],
  narrowing: readonly InClause[],
): string[] {
  // Held to no record at all: no row is one of those, and none is asked for.
  if (narrowing.some((term) => term.ids.size === 0)) return [];
  const pack = (suffix: string, packed: readonly InClause[]): string[] =>
    // Wrap the clauses in parens only when something is appended, so a read
    // with nothing to add keeps the statement it always had.
    packInClauses(
      { prefix: frame.prefix, suffix, wrap: suffix !== '', objectApiName: frame.objectApiName },
      packed,
    );
  const whole = narrowing.map((term) => narrowingTerm(term, term.ids)).join('');
  const room = MAX_STATEMENT_URI_CHARS - uriLength(`${frame.prefix}()${frame.extraSuffix}`);
  if (uriLength(whole) <= room / 2) return pack(`${whole}${frame.extraSuffix}`, clauses);

  const groups = new Map<string, { needed: InClause[]; clauses: InClause[] }>();
  for (const clause of clauses) {
    const needed = narrowing.filter((term) => !implies(clause, term));
    const key = needed.map((term) => term.field).join('|');
    const group = groups.get(key) ?? { needed, clauses: [] };
    group.clauses.push(clause);
    groups.set(key, group);
  }
  const statements: string[] = [];
  for (const group of groups.values()) {
    for (const suffix of narrowingSuffixes(group.needed, room / 2, frame.objectApiName)) {
      statements.push(...pack(`${suffix}${frame.extraSuffix}`, group.clauses));
    }
  }
  return statements;
}

/** Which rows a read finds under the root itself, and the lookups that do not hold those. */
interface RootRows {
  underTheRoot: ReadonlySet<InClause>;
  broughtBy?: ReadonlySet<string>;
}

/**
 * The statements that read the rows under the parents in scope, each held to
 * the required parents the run has — but the rows under the root itself,
 * which the lookups of `broughtBy` do not hold: the record such a lookup
 * names is read by its id. The two are read apart, unless every row under
 * another parent is one under the root already: a deal's roles, each on that
 * deal, are read once, under the deal.
 */
function statementsUnderParents(
  frame: NarrowedFrame,
  clauses: readonly InClause[],
  narrowing: readonly InClause[],
  { underTheRoot, broughtBy }: RootRows,
): string[] {
  const kept = narrowing.filter((term) => !broughtBy?.has(term.field));
  const ofTheRoot = clauses.filter((clause) => underTheRoot.has(clause));
  if (ofTheRoot.length === 0 || kept.length === narrowing.length) {
    return narrowedStatements(frame, clauses, narrowing);
  }
  const heldAtTheRoot = kept.filter((term) => !ofTheRoot.every((clause) => implies(clause, term)));
  const others = clauses.filter((clause) => !underTheRoot.has(clause));
  const allUnderTheRoot = narrowing.some((term) =>
    ofTheRoot.some((clause) => implies(term, clause)),
  );
  return [
    ...narrowedStatements(frame, ofTheRoot, heldAtTheRoot),
    ...(others.length > 0 && !allUnderTheRoot ? narrowedStatements(frame, others, narrowing) : []),
  ];
}

/** What a read of `clauses` leaves out for the lookups `held`: see {@link LeftOutRows}. */
function leftOutOf(
  clauses: readonly InClause[],
  held: readonly HeldLookup[],
  catalog: InClause[],
  { underTheRoot, broughtBy }: RootRows,
): LeftOutRows | undefined {
  const under: InClause[] = [];
  const holding = new Set<HeldLookup>();
  for (const clause of clauses) {
    const terms = held.filter(
      (term) =>
        !implies(clause, term) &&
        !(underTheRoot.has(clause) && broughtBy?.has(term.field) === true),
    );
    if (terms.length === 0) continue;
    under.push(clause);
    for (const term of terms) holding.add(term);
  }
  return under.length > 0
    ? { under, held: held.filter((term) => holding.has(term)), catalog }
    : undefined;
}

/**
 * The `SELECT COUNT()` statements of the rows a read left out (`leftOut`):
 * under a parent in scope, a required lookup naming a record outside it — or
 * every row under it, when no lookup holds them. One, unless the parents do
 * not fit in a query URI.
 *
 * @throws Error when the ids the rows are held to leave a statement no room.
 */
export function leftOutStatements(
  objectApiName: string,
  leftOut: LeftOutRows,
  extraWhere?: string,
): string[] {
  const outside = leftOut.held.map(notInTerm);
  return packInClauses(
    {
      prefix: `SELECT COUNT() FROM ${assertSoqlIdentifier(objectApiName)} WHERE `,
      suffix:
        (outside.length > 0 ? ` AND (${outside.join(' OR ')})` : '') +
        leftOut.catalog.map((term) => narrowingTerm(term, term.ids)).join('') +
        (extraWhere ? ` AND (${extraWhere})` : ''),
      wrap: true,
      objectApiName,
    },
    leftOut.under,
  );
}

/** How to count the rows a read left out: see {@link leftOutCounts}. */
export interface LeftOutCounts {
  /** Each part counts the sum of what its `plus` statements count, less what its `minus` ones do. */
  parts: Array<{ plus: string[]; minus: string[] }>;
  /** Whether no row is counted by two parts: the parts add up. Otherwise the largest is what is sure. */
  disjoint: boolean;
}

/**
 * The counts of the rows a read left out (`leftOut`): those of
 * {@link leftOutStatements}, under one lookup or in one statement adding up.
 *
 * Those write the ids in scope out, as `NOT IN`, in every statement: past
 * some five hundred — an account's contacts — they took more than a query URI
 * holds, the count threw, and the run said nothing of what it left out. Then
 * the rows under each lookup are counted apart: all of them, less those whose
 * required lookups land in scope, counted by lists of the ids in scope that
 * fit, which no two lists count twice.
 *
 * @throws Error when not even that leaves a statement room.
 */
export function leftOutCounts(
  objectApiName: string,
  leftOut: LeftOutRows,
  extraWhere?: string,
): LeftOutCounts {
  let statements: string[];
  try {
    statements = leftOutStatements(objectApiName, leftOut, extraWhere);
  } catch {
    return countedApart(objectApiName, leftOut, extraWhere);
  }
  // Under one lookup, no two statements count the same row; under several, two may.
  if (statements.length === 1 || leftOut.under.length === 1) {
    return { parts: [{ plus: statements, minus: [] }], disjoint: true };
  }
  return { parts: statements.map((soql) => ({ plus: [soql], minus: [] })), disjoint: false };
}

/** {@link leftOutCounts} of each lookup the rows are under, apart. */
function countedApart(
  objectApiName: string,
  leftOut: LeftOutRows,
  extraWhere?: string,
): LeftOutCounts {
  const prefix = `SELECT COUNT() FROM ${assertSoqlIdentifier(objectApiName)} WHERE `;
  const fixed =
    leftOut.catalog.map((term) => narrowingTerm(term, term.ids)).join('') +
    (extraWhere ? ` AND (${extraWhere})` : '');
  const room = MAX_STATEMENT_URI_CHARS - uriLength(`${prefix}()${fixed}`);
  const count = (clause: InClause, suffix: string): string[] =>
    packInClauses({ prefix, suffix: suffix + fixed, wrap: true, objectApiName }, [clause]);
  // A row under a lookup lands in scope through it: only the others hold it.
  const holding = leftOut.under.map((clause) =>
    leftOut.held.filter((term) => !implies(clause, term)),
  );
  const parts = leftOut.under.map((clause, i) => {
    const outside = holding[i].map(notInTerm);
    try {
      return {
        plus: count(clause, outside.length > 0 ? ` AND (${outside.join(' OR ')})` : ''),
        minus: [],
      };
    } catch {
      return {
        plus: count(clause, ''),
        minus: narrowingSuffixes(holding[i], room / 2, objectApiName).flatMap((suffix) =>
          count(clause, suffix),
        ),
      };
    }
  });
  // A row under two lookups is counted under each, unless every lookup that
  // holds the rows under one is held already by the other: an account's
  // relation under the account, and a contact's under the contact.
  const apart = (i: number, j: number): boolean =>
    holding[j].length > 0 && holding[j].every((term) => implies(leftOut.under[i], term));
  const disjoint = leftOut.under.every((_, i) =>
    leftOut.under.every((__, j) => i >= j || apart(i, j) || apart(j, i)),
  );
  return { parts, disjoint };
}

/**
 * The counts of the rows under `under` that no lookup of `beside` holds too:
 * those a run did not read under the records they go with, less the ones it
 * read under others. All of them, less those among them under `beside`.
 *
 * Exact when the ids fit one statement, or under one lookup beside one other;
 * else a row counted twice makes what is left "at least" (`disjoint` false).
 *
 * @throws Error when the filter leaves a statement no room for an id.
 */
export function countsUnderAlone(
  objectApiName: string,
  under: readonly InClause[],
  beside: readonly InClause[],
  extraWhere?: string,
): LeftOutCounts {
  const prefix = `SELECT COUNT() FROM ${assertSoqlIdentifier(objectApiName)} WHERE `;
  const where = extraWhere ? ` AND (${extraWhere})` : '';
  const pack = (suffix: string, clauses: readonly InClause[]): string[] =>
    packInClauses({ prefix, suffix: suffix + where, wrap: true, objectApiName }, clauses);
  const room = (MAX_STATEMENT_URI_CHARS - uriLength(`${prefix}()${where}`)) / 2;

  const plus = pack('', under);
  if (plus.length === 1) {
    if (beside.length === 0) return { parts: [{ plus, minus: [] }], disjoint: true };
    const among = ` AND (${under.map((term) => inTerm(term)).join(' OR ')})`;
    if (uriLength(among) <= room) {
      const minus = pack(among, beside);
      if (minus.length === 1) return { parts: [{ plus, minus }], disjoint: true };
    }
  }
  let disjoint = under.length === 1;
  const parts = under.map((term) => {
    const minus =
      beside.length === 0
        ? []
        : narrowingLists(term, room, objectApiName).map((ids) =>
            pack(narrowingTerm(term, ids), beside),
          );
    if (beside.length > 1 && minus.some((statements) => statements.length > 1)) disjoint = false;
    return { plus: pack('', [term]), minus: minus.flat() };
  });
  return { parts, disjoint };
}

/** The error a statement with no room left for a single Id is refused with. */
function noRoomLeft(objectApiName: string): Error {
  return new Error(
    `Scoped clone for ${objectApiName}: its filter leaves a Salesforce query URI ` +
      `no room for a single record Id. Shorten the filter on this object and run it again.`,
  );
}

/**
 * Lay `clauses` out over as few statements as fit the URI budget.
 *
 * The clauses of one statement are OR-joined, so splitting an Id list across
 * statements selects exactly the union of the rows the single unsplit query
 * would have selected. A small scope still produces the one statement it
 * always did; a large one is cut wherever the next Id would push the
 * statement past {@link MAX_STATEMENT_URI_CHARS} or
 * {@link MAX_IDS_PER_STATEMENT}.
 *
 * This replaces a hard stop at 600 Ids per list, which was both too strict —
 * a clone with more than 600 children refused to run at all — and not strict
 * enough, because the list was repeated once per FK field and three fields
 * near the cap still overflowed the URI.
 *
 * @throws Error when the fixed part of the statement leaves no room for a
 *   single Id — measured against its first group of columns, only a filter
 *   of the object's could get there.
 */
function packInClauses(frame: StatementFrame, clauses: readonly InClause[]): string[] {
  const open = frame.wrap ? '(' : '';
  const close = frame.wrap ? ')' : '';
  const frameLength = uriLength(frame.prefix + open + close + frame.suffix);
  const separatorLength = uriLength(', ');
  const orLength = uriLength(' OR ');

  const statements: string[] = [];
  let terms: Array<{ field: string; values: string[] }> = [];
  let length = frameLength;
  let idCount = 0;

  const flush = (): void => {
    const where = terms.map((t) => `${t.field} IN (${t.values.join(', ')})`).join(' OR ');
    statements.push(`${frame.prefix}${open}${where}${close}${frame.suffix}`);
    terms = [];
    length = frameLength;
    idCount = 0;
  };

  for (const clause of clauses) {
    const clauseFrameLength = uriLength(`${clause.field} IN ()`);
    // A clause cut by a flush reopens as a new term in the next statement.
    let continuesTerm = false;
    for (const id of clause.ids) {
      const value = `'${sanitizeSoqlValue(id)}'`;
      const valueLength = uriLength(value);
      let cost = continuesTerm
        ? separatorLength + valueLength
        : (terms.length > 0 ? orLength : 0) + clauseFrameLength + valueLength;

      const full = length + cost > MAX_STATEMENT_URI_CHARS || idCount >= MAX_IDS_PER_STATEMENT;
      if (terms.length > 0 && full) {
        flush();
        continuesTerm = false;
        cost = clauseFrameLength + valueLength;
      }
      if (terms.length === 0 && length + cost > MAX_STATEMENT_URI_CHARS) {
        throw noRoomLeft(frame.objectApiName);
      }

      if (continuesTerm) {
        terms[terms.length - 1].values.push(value);
      } else {
        terms.push({ field: clause.field, values: [value] });
        continuesTerm = true;
      }
      length += cost;
      idCount++;
    }
  }
  if (terms.length > 0) flush();
  return statements;
}

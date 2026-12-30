/**
 * Record-scope cache used by Forge to clone only the transitive closure
 * of a root record instead of every row of every table in the graph.
 *
 * As each wave of the topological execution completes, the executor adds
 * the IDs it just queried from the source org. Downstream waves use those
 * IDs to build `WHERE foreignKey IN (...)` clauses so children only follow
 * relationships that actually reach the root.
 *
 * The cache is intentionally per-execution (not persisted) because IDs are
 * source-org coordinates that have no meaning across runs.
 */
export class RecordScopeCache {
  private readonly map = new Map<string, Set<string>>();

  /** Per object already read, the IDs its scope held once the read was done. */
  private readonly readScopes = new Map<string, ReadonlySet<string>>();

  /** Per object already read, the IDs of the rows its reads returned; see {@link takenOf}. */
  private readonly taken = new Map<string, Set<string>>();

  /** Per object, the IDs of the rows the run reached from above; see {@link addReached}. */
  private readonly reached = new Map<string, Set<string>>();

  /** Per object, and per object above it, the IDs its reads looked under; see {@link addReadUnder}. */
  private readonly readUnder = new Map<string, Map<string, ReadonlySet<string>>>();

  /**
   * Add one or more IDs for a given object API name.
   * Existing IDs are preserved (set semantics) so multiple wave updates
   * compose without overwriting earlier hits.
   */
  add(objectApiName: string, ids: Iterable<string>): void {
    let bucket = this.map.get(objectApiName);
    if (!bucket) {
      bucket = new Set<string>();
      this.map.set(objectApiName, bucket);
    }
    for (const id of ids) {
      if (id) bucket.add(id);
    }
  }

  /**
   * Add the IDs a read of `objectApiName` returned, and settle its scope.
   *
   * An object is read once, and a row read after it can still point back at
   * it: the account of a key contact, the parent an account's `ParentId`
   * names. Such an ID is kept like any other, and {@link get} returns it, but
   * no read will ever fetch the row it names — so it stays out of
   * {@link scopeOf}. Counted there, it made that row a parent in scope, and
   * every child of it was read and cloned under an account the run never
   * wrote.
   */
  addRead(objectApiName: string, ids: Iterable<string>): void {
    const read = [...ids].filter((id) => id);
    this.add(objectApiName, read);
    this.readScopes.set(objectApiName, new Set(this.map.get(objectApiName)));
    this.take(objectApiName, read);
  }

  private take(objectApiName: string, ids: readonly string[]): void {
    const taken = this.taken.get(objectApiName) ?? new Set<string>();
    for (const id of ids) taken.add(id);
    this.taken.set(objectApiName, taken);
  }

  /**
   * Add the IDs a later read of `objectApiName` returned, and settle its scope
   * as it was with them added: the rows that read took join it, and no ID
   * met of the object since its first read does — no read fetched those.
   * Settled with every ID met, as {@link addRead} settles a read that asked
   * for all of them, a note an order pinned after the notes were read became
   * one in scope, and the comments under it were read into the clone.
   */
  addReadAgain(objectApiName: string, ids: Iterable<string>): void {
    const read = [...ids].filter((id) => id);
    this.add(objectApiName, read);
    this.readScopes.set(
      objectApiName,
      new Set([...(this.readScopes.get(objectApiName) ?? []), ...read]),
    );
    this.take(objectApiName, read);
  }

  /**
   * Take IDs of `objectApiName` out of what the cache holds for it, before
   * its read: no read fetches them. The IDs its read took stay in its scope.
   * Met again afterwards, an ID is cached again as any other.
   */
  forget(objectApiName: string, ids: Iterable<string>): void {
    const bucket = this.map.get(objectApiName);
    if (!bucket) return;
    for (const id of ids) bucket.delete(id);
  }

  /** Get the set of IDs cached for an object, or undefined if none. */
  get(objectApiName: string): ReadonlySet<string> | undefined {
    return this.map.get(objectApiName);
  }

  /**
   * The IDs of the object's rows that are in scope, the ones a child is read
   * under: every ID cached while the object is still to be read, and once it
   * has been read ({@link addRead}), the IDs its scope held then.
   */
  scopeOf(objectApiName: string): ReadonlySet<string> | undefined {
    return this.readScopes.get(objectApiName) ?? this.map.get(objectApiName);
  }

  /**
   * The IDs of the object's rows its reads returned, or undefined while it is
   * still to be read. Its scope ({@link scopeOf}) holds, with them, the IDs
   * its read asked for and did not get back: a contact an account names and
   * the filter on contacts keeps out.
   */
  takenOf(objectApiName: string): ReadonlySet<string> | undefined {
    return this.taken.get(objectApiName);
  }

  /** Whether `objectApiName` has been read ({@link addRead}): its scope is settled. */
  isRead(objectApiName: string): boolean {
    return this.readScopes.has(objectApiName);
  }

  /**
   * Note rows of `objectApiName` the run reached from above: the root, and
   * rows a read found under a parent in scope.
   *
   * The other rows of a read are there because a row read before points at
   * them. Both kinds are cloned; the difference is what they bring. A price
   * book an opportunity names is shared by every sale priced from it, and
   * reading everything under it — as any parent in scope does — took the
   * whole catalog into the clone of one opportunity. See
   * `ScopedSoqlBuildOpts.catalog`.
   */
  addReached(objectApiName: string, ids: Iterable<string>): void {
    let bucket = this.reached.get(objectApiName);
    if (!bucket) {
      bucket = new Set<string>();
      this.reached.set(objectApiName, bucket);
    }
    for (const id of ids) {
      if (id) bucket.add(id);
    }
  }

  /** The IDs of the object's rows the run reached from above ({@link addReached}). */
  reachedOf(objectApiName: string): ReadonlySet<string> | undefined {
    return this.reached.get(objectApiName);
  }

  /**
   * Note that a read of `objectApiName` takes its rows under each of
   * `parents`: of a parent in `fromAboveOnly`, under the rows the run reached
   * from above, of any other, under those in scope — what
   * `ScopedSoqlBuilder.build` reads it under. A parent whose rows come later
   * is one the object was not read under, until it is read again: what goes
   * with those rows is then counted and said (`stages/PastTheGraph.ts`).
   */
  addReadUnder(
    objectApiName: string,
    parents: Iterable<string>,
    fromAboveOnly: ReadonlySet<string>,
  ): void {
    let under = this.readUnder.get(objectApiName);
    if (!under) {
      under = new Map<string, ReadonlySet<string>>();
      this.readUnder.set(objectApiName, under);
    }
    for (const parent of parents) {
      const above = fromAboveOnly.has(parent);
      const ids = above ? this.reached.get(parent) : this.scopeOf(parent);
      if (!ids) continue;
      // A settled scope is never added to, only replaced by a larger one: held
      // as it is. What still grows is copied as it stands.
      const settled = !above && this.isRead(parent);
      const before = under.get(parent);
      under.set(parent, settled ? ids : new Set([...(before ?? []), ...ids]));
    }
  }

  /** The IDs of `parent` the reads of `objectApiName` looked under ({@link addReadUnder}). */
  readUnderOf(objectApiName: string, parent: string): ReadonlySet<string> | undefined {
    return this.readUnder.get(objectApiName)?.get(parent);
  }

  /** True when at least one ID is cached for the given object. */
  has(objectApiName: string): boolean {
    const bucket = this.map.get(objectApiName);
    return bucket !== undefined && bucket.size > 0;
  }

  /** Total number of distinct IDs across all objects. */
  get size(): number {
    let total = 0;
    for (const bucket of this.map.values()) {
      total += bucket.size;
    }
    return total;
  }

  /** Number of objects that have at least one cached ID. */
  get objectCount(): number {
    let count = 0;
    for (const bucket of this.map.values()) {
      if (bucket.size > 0) count++;
    }
    return count;
  }

  /** Iterate `[objectApiName, ids]` pairs in insertion order. */
  entries(): IterableIterator<[string, ReadonlySet<string>]> {
    return this.map.entries();
  }

  /** Reset the cache — used between independent forge executions. */
  clear(): void {
    this.map.clear();
    this.readScopes.clear();
    this.taken.clear();
    this.reached.clear();
    this.readUnder.clear();
  }
}

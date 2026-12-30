import type { ForgeRunStore, StoredMapping } from './ForgeRunStore.js';

/**
 * Manages ID remapping for cloned records during Forge operations.
 *
 * Tracks old Salesforce ID to new Salesforce ID mappings so that
 * lookup fields in child records can be updated to point to the
 * newly created parent records in the target org.
 *
 * Given the store of a run's journal, it keeps them there instead of in
 * memory (see `ForgeRunStore`): every mapping goes to the journal as it is
 * registered, and a lookup reads it back. What an earlier part of the run
 * registered — a run this one resumes — is found and linked to, as a record
 * the target already held is, and counted as none of this part's own.
 */
export class IdRemapper {
  /** @param store - The store of the run's journal; absent, every mapping is held in memory. */
  constructor(private readonly store?: ForgeRunStore) {}

  /** One that holds `mappings` in memory, each as the run came to it. */
  static of(mappings: Iterable<StoredMapping>): IdRemapper {
    const remapper = new IdRemapper();
    for (const { kind, sourceId, targetId, objectApiName } of mappings) {
      if (kind === 'created') remapper.add(sourceId, targetId, objectApiName);
      else if (kind === 'updated' && objectApiName)
        remapper.addUpdated(sourceId, targetId, objectApiName);
      else remapper.addExisting(sourceId, targetId, objectApiName);
    }
    return remapper;
  }

  private readonly map = new Map<string, string>();
  /**
   * Source ids whose target is a record the target org already held, not one
   * this run created. Children link to it all the same; the run summary is
   * what has to tell the two apart.
   */
  private readonly existing = new Set<string>();
  /**
   * Source ids an upsert matched by their external id: the target held the
   * record and the run wrote over it. Children link to it; the run did not
   * create it.
   */
  private readonly updated = new Set<string>();
  /**
   * The object each source id belongs to, where the caller said. The ids
   * alone cannot tell: a custom object's key prefix is the org's own. A run's
   * lineage is counted per object from this, and a mapping registered without
   * an object — reference data matched by name, the standard price book — is
   * left out of it: the run wrote nothing there.
   */
  private readonly objectOf = new Map<string, string>();
  /**
   * Source ids that stand for other source ids (`alias`): a lookup naming one
   * is remapped as if it named the other.
   */
  private readonly aliases = new Map<string, string>();
  /**
   * The records this run created, by the first fifteen characters of their
   * id, held in memory without a store (`createdTarget`): the record the
   * target names when it refuses a row as a copy of one.
   */
  private readonly createdKeys = new Set<string>();

  /**
   * Have a source record the run does not write stand for another it writes
   * in its place: a lookup naming `sourceId` is remapped onto the record
   * `standsFor` goes in as. A price read in a currency the target does not
   * hold active is replaced so by the source's own price in the currency
   * written, and the line items that point at the one point at the other.
   * Registered as a mapping of its own, it read as a record the target
   * already held, and a removal of the run kept the price it had created.
   * Neither counted nor kept in the journal: the run neither created nor
   * linked `sourceId`.
   */
  alias(sourceId: string, standsFor: string): void {
    if (sourceId !== standsFor) this.aliases.set(sourceId, standsFor);
  }

  /**
   * Register a record this run created: a mapping from old ID to new ID.
   *
   * @param objectApiName - The object of the record created. A mapping
   *   registered without one is counted in no object.
   */
  add(oldId: string, newId: string, objectApiName?: string): void {
    if (this.store) {
      this.store.setMapping('created', oldId, newId, objectApiName);
      return;
    }
    this.forgetCreated(oldId);
    this.createdKeys.add(newId.slice(0, 15));
    this.map.set(oldId, newId);
    this.existing.delete(oldId);
    this.updated.delete(oldId);
    this.label(oldId, objectApiName);
  }

  /**
   * Register a source record an upsert matched by its external id and wrote
   * over: the target held it before the run, so its children link to it but
   * the run is not counted as having created it.
   *
   * @param objectApiName - The object both records belong to.
   */
  addUpdated(oldId: string, targetId: string, objectApiName: string): void {
    if (this.store) {
      this.store.setMapping('updated', oldId, targetId, objectApiName);
      return;
    }
    this.forgetCreated(oldId);
    this.map.set(oldId, targetId);
    this.existing.delete(oldId);
    this.updated.add(oldId);
    this.label(oldId, objectApiName);
  }

  /**
   * Register a source record whose counterpart the target org already held —
   * it refused the row as a duplicate and named that record, or the run found
   * it by name — mapped onto that record so its children link to it.
   *
   * @param objectApiName - The object both records belong to; left out for a
   *   row the run only found and never set out to write, such as reference
   *   data matched by name or the standard price book.
   */
  addExisting(oldId: string, existingId: string, objectApiName?: string): void {
    if (this.store) {
      this.store.setMapping('existing', oldId, existingId, objectApiName);
      return;
    }
    this.forgetCreated(oldId);
    this.map.set(oldId, existingId);
    this.existing.add(oldId);
    this.updated.delete(oldId);
    this.label(oldId, objectApiName);
  }

  /**
   * Per object, the source records this run created in the target, the ones
   * it linked to a record the target already held, and — for a run that
   * upserted — the ones it matched by external id and wrote over, counted
   * from the map itself, for the mappings registered with their object.
   */
  countsByObject(): Array<{
    objectApiName: string;
    created: number;
    linked: number;
    updated?: number;
  }> {
    if (this.store) return this.store.countsByObject();
    const counts = new Map<
      string,
      { objectApiName: string; created: number; linked: number; updated: number }
    >();
    for (const [oldId, objectApiName] of this.objectOf) {
      const entry = counts.get(objectApiName) ?? {
        objectApiName,
        created: 0,
        linked: 0,
        updated: 0,
      };
      if (this.existing.has(oldId)) entry.linked++;
      else if (this.updated.has(oldId)) entry.updated++;
      else entry.created++;
      counts.set(objectApiName, entry);
    }
    // Only a run that upserted says how many it updated.
    return [...counts.values()].map(({ updated, ...rest }) =>
      updated > 0 ? { ...rest, updated } : rest,
    );
  }

  /**
   * Per object, the source ids of the records this run created, objects in the
   * order the run first created one of them and ids in the order it created
   * them: what removing the run's records reads backwards. A row linked to a
   * record the target already held, one an upsert matched and wrote over, and
   * a mapping registered without its object, are left out — the run created
   * none of them.
   */
  createdByObject(): Array<{ objectApiName: string; sourceIds: string[] }> {
    const byObject = new Map<string, string[]>();
    if (this.store) {
      for (const { kind, sourceId, objectApiName, earlier } of this.store.mappings()) {
        if (kind !== 'created' || earlier || !objectApiName) continue;
        const sourceIds = byObject.get(objectApiName) ?? [];
        sourceIds.push(sourceId);
        byObject.set(objectApiName, sourceIds);
      }
      return [...byObject].map(([objectApiName, sourceIds]) => ({ objectApiName, sourceIds }));
    }
    for (const [oldId, objectApiName] of this.objectOf) {
      if (this.existing.has(oldId) || this.updated.has(oldId)) continue;
      const sourceIds = byObject.get(objectApiName) ?? [];
      sourceIds.push(oldId);
      byObject.set(objectApiName, sourceIds);
    }
    return [...byObject].map(([objectApiName, sourceIds]) => ({ objectApiName, sourceIds }));
  }

  /** Forget, as created, the record `oldId` was created as, when it is registered again. */
  private forgetCreated(oldId: string): void {
    const before = this.map.get(oldId);
    if (before !== undefined && !this.existing.has(oldId) && !this.updated.has(oldId)) {
      this.createdKeys.delete(before.slice(0, 15));
    }
  }

  /**
   * Whether `targetId` is a record this run created: the target refused a row
   * as a copy of it, and the row linked to it is linked to a record of the
   * run's own, not one the target held before the run. Run on a whole org
   * whose source repeats a value the target keeps unique, the second of ten
   * pairs of accounts were said "linked to records already in the target",
   * all ten linked to an account the run had just written.
   */
  createdTarget(targetId: string): boolean {
    if (this.store) return this.store.createdTarget(targetId);
    return this.createdKeys.has(targetId.slice(0, 15));
  }

  /** Remember the object of a mapping, or forget it when the new one names none. */
  private label(oldId: string, objectApiName: string | undefined): void {
    if (objectApiName) this.objectOf.set(oldId, objectApiName);
    else this.objectOf.delete(oldId);
  }

  /** Whether `oldId` maps onto a record the target already held. */
  isExisting(oldId: string): boolean {
    if (this.store) {
      const mapping = this.store.mapping(oldId);
      return mapping !== undefined && (mapping.kind === 'existing' || mapping.earlier);
    }
    return this.existing.has(oldId);
  }

  /**
   * Whether `oldId` maps onto a record this run created: neither one the
   * target already held nor one an upsert matched and wrote over.
   */
  isCreated(oldId: string): boolean {
    if (this.store) {
      const mapping = this.store.mapping(oldId);
      return mapping !== undefined && mapping.kind === 'created' && !mapping.earlier;
    }
    return this.map.has(oldId) && !this.existing.has(oldId) && !this.updated.has(oldId);
  }

  /**
   * Whether `oldId` maps onto a record the run created, in this part or in an
   * earlier part this one takes up: a record of the run's, which the files
   * the run copies hang on, whichever part wrote it.
   */
  wasCreated(oldId: string): boolean {
    if (this.store) return this.store.mapping(oldId)?.kind === 'created';
    return this.isCreated(oldId);
  }

  /** Whether `oldId` maps onto a record an upsert of the run matched and wrote over, whichever part did. */
  wasUpdated(oldId: string): boolean {
    if (this.store) return this.store.mapping(oldId)?.kind === 'updated';
    return this.updated.has(oldId);
  }

  /**
   * Whether `oldId` maps onto a record the run wrote, in this part or in an
   * earlier one: created, or matched by its external id and written over.
   */
  wasWritten(oldId: string): boolean {
    if (this.store) {
      const kind = this.store.mapping(oldId)?.kind;
      return kind === 'created' || kind === 'updated';
    }
    return this.map.has(oldId) && !this.existing.has(oldId);
  }

  /** Whether an earlier part of the run registered what `oldId` maps onto, and this one nothing since. */
  isOfAnEarlierPart(oldId: string): boolean {
    return this.store?.mapping(oldId)?.earlier === true;
  }

  /**
   * Source ids mapped onto records the target already held, in registration
   * order: with a store, those an earlier part of the run wrote too.
   */
  existingSourceIds(): string[] {
    if (this.store) {
      return [...this.store.mappings()]
        .filter(({ kind, earlier }) => kind === 'existing' || earlier)
        .map(({ sourceId }) => sourceId);
    }
    return [...this.existing];
  }

  /** Source ids an upsert matched by their external id and wrote over, in registration order. */
  updatedSourceIds(): string[] {
    if (this.store) {
      return [...this.store.mappings()]
        .filter(({ kind, earlier }) => kind === 'updated' && !earlier)
        .map(({ sourceId }) => sourceId);
    }
    return [...this.updated];
  }

  /** Get the new ID for an old ID. Returns undefined if not mapped. */
  get(oldId: string): string | undefined {
    const id = this.aliases.get(oldId) ?? oldId;
    if (this.store) return this.store.targetOf(id);
    return this.map.get(id);
  }

  /**
   * Remap all lookup fields in a record.
   * For each field in lookupFields, if the value is a string that
   * exists in the map, it is replaced with the new ID.
   * Non-string values and unmapped IDs are left unchanged.
   */
  remapRecord(record: Record<string, unknown>, lookupFields: string[]): Record<string, unknown> {
    const remapped = { ...record };
    for (const field of lookupFields) {
      const value = remapped[field];
      // Single-lookup pattern (was has() + get(), 2× the cost on
      // hot path of 50K records × 30 lookup fields = 3M lookups).
      if (typeof value === 'string') {
        const id = this.aliases.size > 0 ? (this.aliases.get(value) ?? value) : value;
        const newId = this.store ? this.store.targetOf(id) : this.map.get(id);
        if (newId !== undefined) remapped[field] = newId;
      }
    }
    return remapped;
  }

  /**
   * Put on disk at once what the run registered and holds back: the records
   * a call's answer created, before the run awaits anything else. Held to
   * the next turn, a process killed in between — the window closed, the
   * machine shut down — left the target holding records its journal never
   * named, and a resume wrote them again. Nothing to do without a store.
   */
  persist(): void {
    this.store?.flush();
  }

  /** Get total number of remapped IDs. */
  get count(): number {
    return this.store ? this.store.mappedSize : this.map.size;
  }

  /** Clear all mappings held in memory; a journal's are kept. */
  clear(): void {
    this.aliases.clear();
    this.map.clear();
    this.existing.clear();
    this.updated.clear();
    this.objectOf.clear();
    this.createdKeys.clear();
  }

  /** Serialize all mappings to a plain object for checkpoint persistence. */
  toJSON(): Record<string, string> {
    const result: Record<string, string> = {};
    if (this.store) {
      for (const { sourceId, targetId } of this.store.mappings()) result[sourceId] = targetId;
      return result;
    }
    for (const [key, value] of this.map) {
      result[key] = value;
    }
    return result;
  }

  /** Restore an IdRemapper from a serialized plain object. */
  static fromJSON(data: Record<string, string>): IdRemapper {
    const remapper = new IdRemapper();
    for (const [key, value] of Object.entries(data)) {
      // Defense-in-depth: skip prototype-pollution payloads in case a
      // checkpoint was hand-edited or a future Salesforce field was named
      // `__proto__` (very unlikely, but free to enforce). Map.set is itself
      // immune to proto pollution (vs. obj[k]=v) — the filter is belt-and-
      // suspenders. The typeof key check is dead code (Object.entries
      // always returns string keys) but kept for value safety.
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
      if (typeof value !== 'string') continue;
      remapper.add(key, value);
    }
    return remapper;
  }
}

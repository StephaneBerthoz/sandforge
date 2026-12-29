import type { SeedObjectConfig, SeedRelation } from '@sandforge/shared';
import { seedDependencies, seedEntriesByObject } from '@sandforge/shared';

/**
 * Links reference fields between seed objects and resolves
 * topological insert order based on reference dependencies.
 */
export class ReferenceLinker {
  /**
   * Assign random IDs from availableIds to the referenceField
   * on each record, linking child records to parent records.
   */
  link(
    records: Record<string, unknown>[],
    referenceField: string,
    _targetObject: string,
    availableIds: string[],
  ): Record<string, unknown>[] {
    if (availableIds.length === 0) {
      return records;
    }

    return records.map((record) => ({
      ...record,
      [referenceField]: availableIds[Math.floor(Math.random() * availableIds.length)],
    }));
  }

  /**
   * Topologically sort objects by their reference dependencies.
   * Objects that are depended upon are placed before their dependents.
   * Throws if a circular dependency is detected.
   *
   * A relation that draws its parents from the records of the run makes its
   * child depend on the parent object: the children are given the ids the
   * parents got, so the parents are written first. The entries of an object
   * given more than once are kept together, in the order given: what one of
   * them waits for, all do, and what waits for the object waits for them all.
   */
  resolveInsertOrder(
    objects: SeedObjectConfig[],
    relations: readonly SeedRelation[] = [],
  ): SeedObjectConfig[] {
    const entriesOf = seedEntriesByObject(objects);

    const visited = new Set<string>();
    const visiting = new Set<string>();
    const sorted: SeedObjectConfig[] = [];

    function visit(name: string): void {
      if (visited.has(name)) {
        return;
      }
      if (visiting.has(name)) {
        throw new Error(`Circular dependency detected involving: ${name}`);
      }

      visiting.add(name);

      const entries = entriesOf.get(name) ?? [];
      for (const obj of entries) {
        for (const dep of seedDependencies(obj, relations)) {
          visit(dep);
        }
      }
      for (const obj of entries) sorted.push(obj);

      visiting.delete(name);
      visited.add(name);
    }

    for (const obj of objects) {
      visit(obj.objectApiName);
    }

    return sorted;
  }
}

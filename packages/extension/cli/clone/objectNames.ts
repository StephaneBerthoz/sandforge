/**
 * The objects a clone's line names — its tables, its query's object, what it
 * leaves out, filters and maps —, as the source spells them, whatever the
 * case they were typed in.
 */

import { spelledAmong, withObjectsSpelled } from '../../src/modules/forge/objectNames.js';
import type { CliArgs } from './args.js';

/** What of a line names objects. */
export type ObjectsNamed = Pick<
  CliArgs,
  'tables' | 'roots' | 'excludedObjects' | 'objectSoqlFilters' | 'fieldMappings'
>;

/** `args`, each object it names spelled as `known` does; one `known` does not hold, as typed. */
export function withArgsSpelled<A extends ObjectsNamed>(args: A, known: Iterable<string>): A {
  const names = [...known];
  const among = spelledAmong(names);
  const spelled = <T extends { objectApiName: string }>(named: T): T => ({
    ...named,
    objectApiName: among(named.objectApiName) ?? named.objectApiName,
  });
  return {
    ...withObjectsSpelled(args, names),
    ...(args.tables ? { tables: args.tables.map(spelled) } : {}),
    ...(args.roots?.query ? { roots: { ...args.roots, query: spelled(args.roots.query) } } : {}),
  };
}

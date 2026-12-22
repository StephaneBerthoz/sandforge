/**
 * The objects a clone's line names — its tables, its query's object, what it
 * leaves out, filters and maps —, as the source spells them, whatever the
 * case they were typed in; and those that name no object of the source.
 */

import { spelledAmong, withObjectsSpelled } from '../../src/modules/forge/objectNames.js';
import { nearestName } from '../../src/modules/forge/stages/ScopeResolver.js';
import { envWords, relayedByAnEnvironment } from '../relayWords.js';
import type { RunRefusal } from '../runRefused.js';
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

/**
 * The code a run is refused with, before a row is read, when an object it
 * leaves out, filters or maps is none of the source: exit 2, a line to give
 * otherwise.
 */
export const OBJECT_NAME_UNMATCHED = 'OBJECT_NAME_UNMATCHED';

/**
 * `args`, each object it names spelled as the source does, once discovery has
 * walked it: among the objects reached, then, for a name none of them has,
 * among all the source lists. An object the walk did not reach is taken: the
 * run may add it. One the source has none of is refused: `--exclude-object
 * Contacts` left nothing out, said nowhere, and the contacts were copied.
 *
 * @param reached - The objects discovery reached.
 * @param listObjects - Every object of the source, asked only for a name
 *   discovery did not reach; one that cannot be listed refuses nothing.
 */
export async function objectNamesRead<A extends ObjectsNamed & Pick<CliArgs, 'choicesFrom'>>(
  args: A,
  reached: readonly string[],
  listObjects: () => Promise<ReadonlyArray<{ name: string }>>,
): Promise<{ args: A; refused?: RunRefusal }> {
  const spelled = withArgsSpelled(args, reached);
  const among = new Set(reached);
  const named = [
    ...spelled.excludedObjects.map((object) => ({
      object,
      as: envWords(`--exclude-object ${object}`, `the exclusion of ${object}`),
    })),
    ...Object.keys(spelled.objectSoqlFilters).map((object) => ({
      object,
      as: envWords(`--filter ${object}=…`, `the filter of ${object}`),
    })),
    ...Object.keys(spelled.fieldMappings).map((object) => ({
      object,
      as: envWords(`--map ${object}.…`, `the field mapping of ${object}`),
    })),
  ].filter(({ object }) => !among.has(object));
  if (named.length === 0) return { args: spelled };
  let all: string[];
  try {
    all = (await listObjects()).map(({ name }) => name);
  } catch {
    return { args: spelled };
  }
  const inTheSource = spelledAmong(all);
  const unmatched = named.filter(({ object }) => inTheSource(object) === undefined);
  return {
    args: withArgsSpelled(spelled, all),
    ...(unmatched.length > 0
      ? { refused: unmatchedRefusal(unmatched, all, args.choicesFrom) }
      : {}),
  };
}

/** The refusal of names that are no object of the source, each with the one nearest it. */
function unmatchedRefusal(
  unmatched: ReadonlyArray<{ object: string; as: string }>,
  all: readonly string[],
  choicesFrom: CliArgs['choicesFrom'],
): RunRefusal {
  const words = unmatched.map(({ object, as }) => {
    const nearest = nearestName(object, all);
    return `${as}: the source has no object ${object}${nearest !== undefined ? ` (${nearest}?)` : ''}`;
  });
  // A file's choice is the file's to change: no flag gave it.
  const where = relayedByAnEnvironment()
    ? ' of the template the resource names'
    : choicesFrom
      ? ` of the line, or of ${choicesFrom.flag} ${choicesFrom.path}`
      : '';
  const [it, them] = unmatched.length === 1 ? ['it', 'it'] : ['they', 'them'];
  return {
    code: OBJECT_NAME_UNMATCHED,
    message:
      `${words.join('; ')}: ${it} would change nothing, and the run would copy every record ` +
      `${it} ${unmatched.length === 1 ? 'was' : 'were'} to leave out or change. Name each object ` +
      `by its API name, whatever its case, or take ${them} out${where}.`,
  };
}

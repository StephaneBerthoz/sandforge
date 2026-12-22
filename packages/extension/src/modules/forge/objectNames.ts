/**
 * The objects a run's choices name, read whatever the case they are typed in.
 *
 * SOQL and the REST API take an object's name in any case, and a query typed
 * `FROM account` reads the accounts. Everything a run holds goes by the name
 * the org spells: a filter, an exclusion or a mapping kept under `account`
 * was looked up as `Account`, found nothing, and was dropped without a word.
 */

import type { ForgeConfig } from '@sandforge/shared';

/** What `byObject` holds for `objectApiName`, whatever the case its name was typed in. */
export function entryOf<T>(
  byObject: Readonly<Record<string, T>> | undefined,
  objectApiName: string,
): T | undefined {
  if (byObject === undefined) return undefined;
  const exact = byObject[objectApiName];
  if (exact !== undefined) return exact;
  const name = objectApiName.toLowerCase();
  return Object.entries(byObject).find(([typed]) => typed.toLowerCase() === name)?.[1];
}

/** Spells a name as `known` does, whatever the case it is typed in; undefined for one it does not hold. */
export function spelledAmong(known: Iterable<string>): (typed: string) => string | undefined {
  const names = new Map([...known].map((name) => [name.toLowerCase(), name]));
  return (typed) => names.get(typed.toLowerCase());
}

/** The choices of a run kept by object. */
export type ObjectChoices = Pick<
  ForgeConfig,
  'excludedObjects' | 'objectSoqlFilters' | 'fieldMappings'
>;

/**
 * `choices`, each object named as `known` spells it, one `known` does not
 * hold as typed. Of one object typed in two cases, the filter given last
 * stands, as it does of one typed twice alike, and the mappings add up.
 */
export function withObjectsSpelled<C extends ObjectChoices>(
  choices: C,
  known: Iterable<string>,
): C {
  const { excludedObjects, objectSoqlFilters, fieldMappings } = choices;
  if (!excludedObjects && !objectSoqlFilters && !fieldMappings) return choices;
  const among = spelledAmong(known);
  const spelled = (typed: string): string => among(typed) ?? typed;
  const mappings: Record<string, Record<string, string>> = {};
  for (const [typed, renames] of Object.entries(fieldMappings ?? {})) {
    mappings[spelled(typed)] = { ...mappings[spelled(typed)], ...renames };
  }
  return {
    ...choices,
    ...(excludedObjects ? { excludedObjects: [...new Set(excludedObjects.map(spelled))] } : {}),
    ...(objectSoqlFilters
      ? {
          objectSoqlFilters: Object.fromEntries(
            Object.entries(objectSoqlFilters).map(([typed, where]) => [spelled(typed), where]),
          ),
        }
      : {}),
    ...(fieldMappings ? { fieldMappings: mappings } : {}),
  };
}

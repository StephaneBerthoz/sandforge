import type { SlicedOrg } from './slicedOrg.js';

/** The object a statement reads. */
const readOf = (soql: string): string | undefined => /\bFROM (\w+)/.exec(soql)?.[1];

/** What an object the org holds no record of says of itself: an Id, and an address to mask. */
const EMPTY_FIELDS = [
  { name: 'Id', label: 'Record ID', type: 'id', createable: false, updateable: false },
  { name: 'Email', label: 'Email', type: 'email', createable: true, updateable: true },
];

/**
 * A connection to an org that holds records of its one object alone, every
 * other described and empty: a {@link SlicedOrg} answers its own rows whatever
 * the object asked, which a run over several takes for theirs. The global
 * describe lists `listed`, each a user reads, writes and has a page of.
 *
 * @param listed - The objects of the org, by API name.
 */
export function oneObjectHeld(org: SlicedOrg, listed: readonly string[]): Record<string, unknown> {
  const { connection } = org;
  const query = connection.query as (soql: string, options?: unknown) => Promise<unknown>;
  const describe = connection.describe as (name: string) => Promise<unknown>;
  return {
    ...connection,
    query: async (soql: string, options?: unknown) =>
      readOf(soql) === org.objectApiName
        ? query(soql, options)
        : { done: true, totalSize: 0, records: [] },
    describe: async (name: string) =>
      name === org.objectApiName
        ? describe(name)
        : {
            name,
            label: name,
            keyPrefix: null,
            createable: true,
            updateable: true,
            queryable: true,
            fields: EMPTY_FIELDS.map((field) => ({
              ...field,
              nillable: field.name !== 'Id',
              permissionable: field.updateable,
            })),
            recordTypeInfos: [],
            childRelationships: [],
          },
    describeGlobal: async () => ({
      sobjects: listed.map((name) => ({
        name,
        queryable: true,
        updateable: true,
        layoutable: true,
      })),
    }),
  };
}

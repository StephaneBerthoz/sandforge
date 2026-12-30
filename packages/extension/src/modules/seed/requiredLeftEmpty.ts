/**
 * What a seed's dry run answers in place of the org, record by record: the id
 * it plans the record under, or the refusal the org would give a record that
 * leaves empty a field it requires.
 *
 * It answered an id for every record: a template whose rule on a contact's
 * last name held no value was told that a real run would go, and the run was
 * refused each record. The fields are those a CSV import without a column for
 * them is told of (`requiredFieldsUnmapped`), read here for each record, as a
 * row of a template may give what another leaves out.
 */

import { requiredFieldsUnmapped } from '@sandforge/shared';

import type { DescribedFields } from './describedFields.js';
import type { InsertResult } from './SeedOrchestrator.js';

/** Whether a record gives a field a value: sent empty, the org counts it as missing. */
const isGiven = (value: unknown): boolean => value !== undefined && value !== null && value !== '';

/** The refusal of a record that leaves these fields empty, in the form the org gives its own. */
function refusalOf(fields: readonly string[]): string {
  return `REQUIRED_FIELD_MISSING: Required fields would stay empty: [${fields.join(', ')}]`;
}

/**
 * The answer of a dry run to the records an insert would send.
 *
 * @param described - The object's fields, from the describe the run already reads.
 */
export function requiredLeftEmptyIn(
  described: Pick<DescribedFields, 'onCreate'>,
): (
  objectApiName: string,
  records: readonly Record<string, unknown>[],
  nextId: () => string,
) => Promise<InsertResult & Required<Pick<InsertResult, 'rows'>>> {
  return async (objectApiName, records, nextId) => {
    let fields: Awaited<ReturnType<DescribedFields['onCreate']>> = [];
    let unread: string | undefined;
    try {
      fields = await described.onCreate(objectApiName);
    } catch (err: unknown) {
      unread = err instanceof Error ? err.message : String(err);
    }
    const rows = records.map((record) => {
      const given = new Set(Object.keys(record).filter((field) => isGiven(record[field])));
      const lacking = requiredFieldsUnmapped(fields, given, objectApiName);
      return lacking.length > 0
        ? { error: refusalOf(lacking.map(({ field }) => field)) }
        : { id: nextId() };
    });
    return {
      successIds: rows.flatMap((row) => row.id ?? []),
      errors: rows.flatMap((row) => row.error ?? []),
      rows,
      ...(unread !== undefined
        ? {
            notes: [
              `The fields ${objectApiName} requires could not be read (${unread}): a record ` +
                'lacking one would be refused, and is counted here all the same.',
            ],
          }
        : {}),
    };
  };
}

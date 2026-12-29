/**
 * What a removal reads beside its own records, read to its end.
 *
 * Asked once, a statement is answered with the rows of one read: those of its
 * `LIMIT`, or the first page the org gives. Taken for all there is, a set of
 * alike records that still named others read as empty; refused whole, what the
 * read did tell was lost with the rest.
 */
import { mayHoldMore } from '../../modules/forge/everyDependent.js';
import { everyRow } from './contactRelations.js';

/** The `LIMIT` a statement of one read ends with. */
const ONE_READ = / LIMIT \d+$/;

/**
 * Every row `statement` tells. It is sent as it is, and answers alone nearly
 * always; one that may hold more is asked again from the first id, a page
 * after the other.
 *
 * @param ask - The org's query, or its query of the recycle bin.
 * @param statement - A `SELECT Id, … FROM … WHERE …`, with the `LIMIT` of one
 *   read or none. Its `Id` is what the pages go by.
 * @throws When the org refuses one of the reads.
 */
export async function everyRowOf(
  ask: (soql: string) => Promise<{ records: unknown[]; totalSize?: number }>,
  statement: string,
): Promise<Array<Record<string, unknown>>> {
  const answer = await ask(statement);
  if (!mayHoldMore(answer)) return rowsIn(answer.records);
  const [select, where] = splitAtWhere(statement.replace(ONE_READ, ''));
  const rows = await everyRow({ query: ask }, select, where, () => false);
  return rowsIn(rows ?? []);
}

/** The rows an answer holds, less what is no row. */
function rowsIn(records: readonly unknown[]): Array<Record<string, unknown>> {
  return records.filter(
    (row): row is Record<string, unknown> => typeof row === 'object' && row !== null,
  );
}

/** A statement's `SELECT … FROM …`, and the conditions of its `WHERE`. */
function splitAtWhere(statement: string): [select: string, where: string] {
  const at = statement.indexOf(' WHERE ');
  return [statement.slice(0, at), statement.slice(at + ' WHERE '.length)];
}

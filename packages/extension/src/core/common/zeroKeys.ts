/**
 * `rows` for an upsert by REST, a key that is the number 0 boxed: jsforce
 * takes a falsy key for none and refuses the whole call, each of its records
 * with it. A boxed 0 is truthy, and goes in the JSON as the 0 it is.
 */
export function withZeroKeysTaken(
  rows: Record<string, unknown>[],
  externalIdField: string,
): Record<string, unknown>[] {
  return rows.some((row) => row[externalIdField] === 0)
    ? rows.map((row) =>
        row[externalIdField] === 0 ? { ...row, [externalIdField]: Object(0) as unknown } : row,
      )
    : rows;
}

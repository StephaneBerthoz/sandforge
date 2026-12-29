/**
 * The plain query that answers what a read through `queryAll` kept to the live
 * rows does, in a fake org that archives none: tasks and events are read so
 * (`archivedAsked`), and a fake that reads the statements of plain queries
 * answers them once given back in that form.
 *
 * Lives under `src/test/` with no `.test.ts` suffix: a helper, not a suite.
 */
export function plainRead<O extends { scanAll?: boolean }>(
  soql: string,
  options?: O,
): { soql: string; options?: O } {
  const read = /^(.*?) WHERE (?:\((.*)\) AND )?IsDeleted = false( (?:GROUP|ORDER|LIMIT) .*)?$/.exec(
    soql,
  );
  if (!options?.scanAll || !read) return { soql, ...(options && { options }) };
  const [, head, where, tail = ''] = read;
  return { soql: `${head}${where ? ` WHERE ${where}` : ''}${tail}` };
}

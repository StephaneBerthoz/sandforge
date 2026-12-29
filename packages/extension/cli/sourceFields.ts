/**
 * The fields the read of an object names, from the describe of its org.
 */

import type { Connection } from 'jsforce';

/**
 * What reads the fields to name of an object: every one its describe lists
 * but an address or a location, compounds whose parts it names. Each object is
 * described once: one read by its related records' ids is read 200 at a time.
 * A describe that failed is asked again.
 *
 * @param conn - The connection of the org the objects are read in.
 */
export function sourceFieldsOf(
  conn: Pick<Connection, 'sobject'>,
): (objectApiName: string) => Promise<string[]> {
  const known = new Map<string, Promise<string[]>>();
  const asked = async (objectApiName: string): Promise<string[]> =>
    (await conn.sobject(objectApiName).describe()).fields
      .filter(({ type }) => type !== 'address' && type !== 'location')
      .map(({ name }) => name);
  return (objectApiName) => {
    const held = known.get(objectApiName);
    if (held) return held;
    const fields = asked(objectApiName);
    known.set(objectApiName, fields);
    fields.catch(() => known.delete(objectApiName));
    return fields;
  };
}

/**
 * What a reload's purge leaves on the records it writes to and does not
 * delete, kept with the load that created them.
 *
 * An order set to Draft for its delete then given its status back, or a
 * person account whose contact the purge deactivated — one record to the org,
 * which dates both when either is written —, holds a date later than its
 * load's. Read by that date alone, the load's removal keeps it as changed
 * since, and the next reload is refused over it, nobody having touched it.
 */

/** A record by its first fifteen characters: the same record, whichever length its id is written in. */
function recordKey(id: string): string {
  return id.slice(0, 15);
}

/** Reads some records of an object by id, with `fields`. */
type ReadRecords = (
  objectApiName: string,
  fields: readonly string[],
  ids: readonly string[],
) => Promise<Array<Record<string, unknown>>>;

/**
 * Of `ids`, those still as their load left them: modified no later than the
 * date `datedBy` holds for each, by its key. None when they cannot be read,
 * or are not dated: nothing tells then what someone changed.
 */
export async function asTheirLoadLeft(
  read: ReadRecords,
  objectApiName: string,
  ids: readonly string[],
  datedBy: ReadonlyMap<string, number>,
): Promise<string[]> {
  if (ids.length === 0) return [];
  try {
    const rows = await read(objectApiName, ['LastModifiedDate'], ids);
    return rows.flatMap(({ Id, LastModifiedDate }) =>
      typeof Id === 'string' &&
      Date.parse(String(LastModifiedDate)) <= (datedBy.get(recordKey(Id)) ?? Number.NaN)
        ? [Id]
        : [],
    );
  } catch {
    return [];
  }
}

/**
 * The `LastModifiedDate` of each of `ids`, by its id, that `user`, by its
 * key, modified last: whom the purge writes as. One someone else modified
 * last is left out, however soon after the purge: read by its date alone, an
 * edit that came between the two was kept as the purge's doing, and the
 * load's removal deleted the record it was made on. None when they cannot be
 * read: the removal then reads them as changed since the load, and keeps them
 * unless asked to take those too.
 */
export async function stampsLeft(
  read: ReadRecords,
  objectApiName: string,
  ids: readonly string[],
  user: string | undefined,
): Promise<Record<string, string>> {
  if (ids.length === 0 || user === undefined) return {};
  try {
    const rows = await read(objectApiName, ['LastModifiedDate', 'LastModifiedById'], ids);
    return Object.fromEntries(
      rows.flatMap(({ Id, LastModifiedDate, LastModifiedById }) =>
        typeof Id === 'string' &&
        typeof LastModifiedDate === 'string' &&
        typeof LastModifiedById === 'string' &&
        recordKey(LastModifiedById) === user
          ? [[Id, LastModifiedDate]]
          : [],
      ),
    );
  } catch {
    return {};
  }
}

/** Keep `stamps` with the loads that created the records they name; unkept when the file refuses. */
export async function keepStamps(
  store: { recordStamps(stamps: Readonly<Record<string, string>>): Promise<boolean> },
  stamps: Readonly<Record<string, string>>,
): Promise<void> {
  if (Object.keys(stamps).length === 0) return;
  try {
    await store.recordStamps(stamps);
  } catch {
    // As unread: the removal reads them as changed since the load.
  }
}

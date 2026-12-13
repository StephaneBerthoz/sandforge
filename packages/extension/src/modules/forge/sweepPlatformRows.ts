/**
 * What the platform writes with a record a sweep reads (`ForgeRunSweep`):
 * rows the run's user created in the run's window that no automation made,
 * which go with the record they belong to. A sweep reads them as links a tie
 * is read through, and nothing more: never in a class, never counted against
 * the bound of what it takes of one object, never among the records of
 * another part of the run.
 *
 * - A person account's own contact, which the platform makes and deletes
 *   with the account.
 * - The post of a record's creation (`RECORD_CREATED_POST`), which the
 *   platform writes in the record's save when a feed tracks its object.
 *
 * Counted against the bound, the contacts of two person accounts put an
 * object of 9 999 contacts a flow made past it, and the read after the run
 * said it could not look at it; counted for another part of a run taken up,
 * they were said left by the part removed, which its own sweep never counts.
 */

/** What tells a row a sweep read as one the platform wrote with a record. */
export interface PlatformFlags {
  /** A person account's own contact. */
  personContact?: true;
  /** The platform's post of a record's creation. */
  recordCreatedPost?: true;
}

/** A row a sweep read, as far as the rules here need it. */
export interface PlatformRow extends PlatformFlags {
  id: string;
  /** Its lookups read, field by field, to a record id's first fifteen characters. */
  references: ReadonlyArray<{ field: string; key: string }>;
}

/** A record by its first fifteen characters: the same record, whichever length its id is written in. */
function recordKey(id: string): string {
  return id.slice(0, 15);
}

/** Whether the platform wrote `row` with a record: a link of a tie, and nothing more. */
export function platformWritten(row: PlatformFlags): boolean {
  return row.personContact === true || row.recordCreatedPost === true;
}

/**
 * Of the rows the platform wrote with a record ({@link platformWritten}),
 * by key, those a row it may take reaches, through them alone: a tie is read
 * through those, and only through those. Nothing more is read for the rest —
 * neither what the run's records point at among them, nor when the records
 * of the run they hang from were created: a sweep of 100 000 person
 * accounts' contacts nothing hung under sent one query of each per 200
 * contacts, 1 000 in all, for no record it could take.
 */
export function platformLinksReached(
  found: ReadonlyMap<string, readonly PlatformRow[]>,
): Set<string> {
  const platform = new Map<string, PlatformRow>();
  for (const rows of found.values()) {
    for (const row of rows) if (platformWritten(row)) platform.set(recordKey(row.id), row);
  }
  const reached = new Set<string>();
  if (platform.size === 0) return reached;
  const next: PlatformRow[] = [];
  const reach = (row: PlatformRow): void => {
    for (const { key } of row.references) {
      const link = platform.get(key);
      if (!link || reached.has(key)) continue;
      reached.add(key);
      next.push(link);
    }
  };
  for (const rows of found.values()) {
    for (const row of rows) if (!platformWritten(row)) reach(row);
  }
  for (let link = next.pop(); link; link = next.pop()) reach(link);
  return reached;
}

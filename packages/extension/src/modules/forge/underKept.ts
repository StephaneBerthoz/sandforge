/**
 * What a removal takes from under the records it keeps.
 *
 * A record changed since the run stays, and what the run wrote under it goes
 * all the same, but for what the platform locks under it: an order in Draft a
 * colleague had changed was kept, and lost the lines the run had given it,
 * which nothing said, neither before the removal nor after. A preview and a
 * removal both read those lines before anything is deleted: a preview counts
 * the ones it would send, a removal the ones it took.
 */
import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';
import { describedObjectSchema } from '../dataops/DataQualityScanner.js';
import { idLists, inPool, type OrgSession } from '../dataops/RecordRemoval.js';

/** Reads of what hangs from the records kept sent at once, as the removal's own reads are. */
const READS_AT_ONCE = 4;

/** Rows one read takes; one that fills it is asked for the rest, past the last it read. */
const ROWS_READ = 2_000;

/** What a removal took, or would take, from under the records of one object it keeps. */
export interface TakenUnderKept {
  count: number;
  /** Their objects, by API name. */
  objects: string[];
}

/** By object of the records kept, the run's own records that hang from them: by key, with their object. */
export type UnderKept = ReadonlyMap<string, ReadonlyMap<string, string>>;

/** The run's records, as this reads them: by the key of each, and their objects. */
export interface RecordsOfTheRun {
  has(key: string): boolean;
  readonly objects: ReadonlyArray<{ readonly objectApiName: string }>;
}

/** The key of a record: its id's first fifteen characters. */
const keyOf = (id: string): string => id.slice(0, 15);

/**
 * The run's own records that hang from those of `kept`, through a
 * relationship the org deletes along or restricts their delete by, as they
 * stand before the removal's first write. An object that cannot be described,
 * or read by such a relationship, is passed over: what goes from under it is
 * said by no count.
 *
 * @param kept - By object, the ids of the run's records the removal keeps as changed.
 */
export async function underKeptRead(
  org: Pick<OrgSession, 'query' | 'describe'>,
  kept: ReadonlyMap<string, readonly string[]>,
  run: RecordsOfTheRun,
  stopped: () => boolean,
): Promise<UnderKept> {
  const objects = new Set(run.objects.map(({ objectApiName }) => objectApiName));
  const under = new Map<string, Map<string, string>>();
  for (const [objectApiName, ids] of kept) {
    if (ids.length === 0 || stopped()) continue;
    const found = new Map<string, string>();
    const reads = (await relationshipsOf(org, objectApiName, objects)).flatMap(
      ({ childSObject, field }) =>
        idLists(ids).map((list) => async (): Promise<void> => {
          for (let after = ''; !stopped();) {
            const { records } = await org.query(
              `SELECT Id FROM ${assertSoqlIdentifier(childSObject)} ` +
                `WHERE ${assertSoqlIdentifier(field)} IN (${list})` +
                `${after && ` AND Id > '${after}'`} ORDER BY Id LIMIT ${ROWS_READ}`,
            );
            const read = records.flatMap((row) => idOf(row) ?? []);
            for (const id of read) if (run.has(keyOf(id))) found.set(keyOf(id), childSObject);
            const last = read.at(-1);
            if (records.length < ROWS_READ || last === undefined) return;
            after = last;
          }
        }),
    );
    await inPool(
      reads.map((read) => () => read().catch(() => undefined)),
      READS_AT_ONCE,
    );
    if (found.size > 0) under.set(objectApiName, found);
  }
  return under;
}

/** Of the records of `under`, those that `goes` says go, counted; undefined when none does. */
export function takenUnder(
  under: ReadonlyMap<string, string> | undefined,
  goes: (key: string) => boolean,
): TakenUnderKept | undefined {
  const objects = [...(under ?? [])].flatMap(([key, object]) => (goes(key) ? [object] : []));
  return objects.length > 0
    ? { count: objects.length, objects: [...new Set(objects)].sort() }
    : undefined;
}

/** The relationships through which records of `objects` hang from one of `objectApiName`. */
export async function relationshipsOf(
  org: Pick<OrgSession, 'describe'>,
  objectApiName: string,
  objects: ReadonlySet<string>,
): Promise<Array<{ childSObject: string; field: string }>> {
  try {
    const { childRelationships = [] } = describedObjectSchema.parse(
      await org.describe(objectApiName),
    );
    return childRelationships.filter(
      ({ childSObject, cascadeDelete, restrictedDelete }) =>
        objects.has(childSObject) && (cascadeDelete === true || restrictedDelete === true),
    );
  } catch {
    return [];
  }
}

function idOf(row: unknown): string | undefined {
  const id = typeof row === 'object' && row !== null && 'Id' in row ? row.Id : undefined;
  return typeof id === 'string' ? id : undefined;
}

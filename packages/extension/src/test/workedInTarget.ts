/**
 * A target that dates each write to its second and names who made it, where a
 * colleague types while a run writes: the updates a run makes of records it
 * wrote go through it held to a date, and it refuses alone the record changed
 * later. It takes any object and any field: what a run is refused for is told
 * by the orgs that ask the real describes.
 *
 * Lives under `src/test/` with no `.test.ts` suffix: a helper, not a suite.
 */
import { CHANGED_SINCE_REFUSAL, type WriteCondition } from '../core/common/updateUnlessChanged.js';
import type { WriterCalls } from '../modules/sync/BulkDataWriter.js';

type Row = Record<string, unknown>;

/** An id of the given key prefix. */
export const fakeId = (prefix: string, n: number): string =>
  `${prefix}${String(n).padStart(12, '0')}AAA`;

/** The user the run writes as, and the one who works in the target meanwhile. */
export const RUN = fakeId('005', 1);
export const COLLEAGUE = fakeId('005', 2);

/** How the target answers a write, as the writers of the modules read it. */
interface Answer {
  id: string;
  success: boolean;
  errors: string[];
  created?: boolean;
}

export type WorkedInTarget = ReturnType<typeof workedInTarget>;

/**
 * The target.
 *
 * @param given.prefixes - The key prefix of each object it is sent.
 * @param given.bornWith - What a record of an object holds beside what it is sent.
 * @param given.inserted - What the colleague does once an insert, or an
 *   upsert, went in and what the run asks at its answer was answered.
 */
export function workedInTarget(given: {
  prefixes: Readonly<Record<string, string>>;
  bornWith?: Readonly<Record<string, Row>>;
  inserted?: (objectApiName: string, target: WorkedInTarget) => void;
}) {
  const held = new Map<string, Row>();
  const reads: string[] = [];
  let now = Date.parse('2026-12-01T09:00:00.000Z');
  let next = 900;
  const date = (): string => {
    now += 1_000;
    return new Date(now).toISOString().replace('Z', '+0000');
  };
  const named = (name: string): Row =>
    [...held.values()].find((one) => (one.Name ?? one.LastName) === name) ?? {};
  const target = {
    held,
    reads,
    /** The record of that name, or last name. */
    named,
    /** What a colleague, unless said, types in the record of that name, dated as it is saved. */
    edit: (name: string, values: Row, by = COLLEAGUE): void => {
      Object.assign(named(name), values, { LastModifiedDate: date(), LastModifiedById: by });
    },
    insert: async (objectApiName: string, records: readonly Row[]): Promise<Answer[]> => {
      const answers = records.map((record) => {
        const id = fakeId(given.prefixes[objectApiName], next++);
        const at = date();
        held.set(id, {
          ...given.bornWith?.[objectApiName],
          ...record,
          Id: id,
          CreatedDate: at,
          CreatedById: RUN,
          LastModifiedDate: at,
          LastModifiedById: RUN,
        });
        return { id, success: true, errors: [], created: true };
      });
      given.inserted?.(objectApiName, target);
      return answers;
    },
    /** Writes over the record that holds the same `key`, creates the others, and tells the call as a writer does. */
    upsert: async (
      objectApiName: string,
      key: string,
      records: readonly Row[],
      calls?: WriterCalls,
    ): Promise<Answer[]> => {
      await calls?.sending(objectApiName, 'upsert', records.length);
      const answers = records.map((record): Answer => {
        const known = [...held.values()].find((one) => one[key] === record[key]);
        const id = String(known?.Id ?? fakeId(given.prefixes[objectApiName], next++));
        const at = date();
        held.set(id, {
          ...(known ?? {
            ...given.bornWith?.[objectApiName],
            Id: id,
            CreatedDate: at,
            CreatedById: RUN,
          }),
          ...record,
          LastModifiedDate: at,
          LastModifiedById: RUN,
        });
        return { id, success: true, errors: [], created: known === undefined };
      });
      calls?.answered(objectApiName, 'upsert', answers);
      await new Promise((resolve) => setImmediate(resolve));
      given.inserted?.(objectApiName, target);
      return answers;
    },
    update: async (records: readonly Row[], condition?: WriteCondition): Promise<Answer[]> =>
      records.map((record) => {
        const id = String(record.Id);
        const known = held.get(id);
        if (
          Date.parse(String(known?.LastModifiedDate)) > (condition?.unmodifiedSince ?? Infinity)
        ) {
          const { statusCode, message } = CHANGED_SINCE_REFUSAL;
          return { id, success: false, errors: [`${statusCode}: ${message}`] };
        }
        held.set(id, { ...known, ...record, LastModifiedDate: date(), LastModifiedById: RUN });
        return { id, success: true, errors: [] };
      }),
    query: async (soql: string): Promise<Row[]> => {
      reads.push(soql);
      return [...held.values()]
        .filter(({ Id }) => soql.includes(`'${String(Id)}'`))
        .map((record) => ({ ...record }));
    },
    /** Its clock, two seconds on each time it is asked. */
    serverTime: async (): Promise<string> => new Date((now += 2_000)).toISOString(),
  };
  return target;
}

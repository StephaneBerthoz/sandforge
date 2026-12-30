/**
 * The writes a run sends through the calls it is handed (`updateRecords`,
 * `deleteRecords`, `insertFile`…), each noted while it is out as its inserts
 * are (`callsOut.ts`).
 *
 * A clone noted the calls that create its records, from its journal, and none
 * of those it sends after them: the lookups its second pass sets, the statuses
 * it gives back, the roles of its relations. Killed during one, a rewind
 * launched right after read the records as they stood before it.
 */

import type { BulkWriteRecordsOptions } from '../forge/ForgeExecutor.js';
import type { CallDoing, CallGoing, CallsOut } from './callsOut.js';

/** The object an article is published through. */
const ARTICLE_VERSION = 'KnowledgeArticleVersion';

/** A write sent as `(orgId, objectApiName, rows)`. */
const rowsSent =
  (doing: CallDoing) =>
  ([, objectApiName, rows]: readonly unknown[]): CallGoing => ({
    doing,
    objectApiName: objectApiName as string,
    rows: (rows as readonly unknown[]).length,
  });

/** What each write does to the records it is sent; the Bulk API jobs are {@link jobNoted}'s. */
const DOES: ReadonlyMap<PropertyKey, (args: readonly unknown[]) => CallGoing> = new Map([
  ['insertRecords', rowsSent('insert')],
  ['updateRecords', rowsSent('update')],
  ['deleteRecords', rowsSent('delete')],
  [
    'insertFile',
    ([, objectApiName]: readonly unknown[]): CallGoing => ({
      doing: 'insert',
      objectApiName: objectApiName as string,
      rows: 1,
    }),
  ],
  [
    'publishArticle',
    (): CallGoing => ({ doing: 'update', objectApiName: ARTICLE_VERSION, rows: 1 }),
  ],
]);

/** A write of the run, whose first argument names its org. */
type Write = (...args: unknown[]) => Promise<unknown>;

/**
 * Send the updates of a Bulk API job, noted from before it is opened. Once it
 * is, the note stays whatever the job is said to have come to: the org says of
 * it, by its id, whether it still runs. One never opened writes nothing.
 */
async function jobNoted(callsOut: CallsOut, args: unknown[], send: Write): Promise<unknown> {
  const [orgId, objectApiName, operation, rows, options] = args as [
    string,
    string,
    string,
    readonly unknown[],
    BulkWriteRecordsOptions,
  ];
  const noted = callsOut.noted({ doing: 'update', objectApiName, rows: rows.length });
  if (!noted) return send(...args);
  let opened = false;
  const told: BulkWriteRecordsOptions = {
    ...options,
    onOpened: (job) => {
      opened = true;
      noted.opened(job);
      options.onOpened?.(job);
    },
  };
  try {
    const answer = await send(orgId, objectApiName, operation, rows, told);
    noted.answered();
    return answer;
  } catch (err: unknown) {
    if (!opened) noted.answered();
    throw err;
  }
}

/**
 * `deps`, each of its writes noted in `callsOut` while it is out: none while
 * the run has none, a simulation's.
 *
 * @param keptElsewhere - Whether the run notes a call of an object itself, from
 *   its journal: it is not noted twice.
 */
export function writesNotedIn<D extends object>(
  deps: D,
  callsOut: () => CallsOut | undefined,
  keptElsewhere: (write: PropertyKey, objectApiName: string) => boolean = () => false,
): D {
  return new Proxy(deps, {
    get: (target, property, receiver) => {
      const value: unknown = Reflect.get(target, property, receiver);
      const does = DOES.get(property);
      if (typeof value !== 'function' || (!does && property !== 'bulkWriteRecords')) return value;
      const send: Write = async (...args) => (await Reflect.apply(value, target, args)) as unknown;
      return async (...args: unknown[]): Promise<unknown> => {
        const calls = callsOut();
        if (!calls) return send(...args);
        // Its inserts and upserts are the run's own rows, kept in its journal.
        if (!does) return args[2] === 'update' ? jobNoted(calls, args, send) : send(...args);
        const call = does(args);
        if (keptElsewhere(property, call.objectApiName)) return send(...args);
        return calls.through(call, () => send(...args));
      };
    },
  });
}

/**
 * What a clone keeps of the dates its writes move on the records of other
 * runs, for their removals to read them by (`MovedDates`): a line it copies
 * dates the opportunity a sync made, and that sync's removal then kept it as
 * changed since. A clone writes through its deps, object by object, and not
 * through a session's writer. `ResumeStamps` keeps the same of the parts of
 * one clone, in its journal.
 */

import type { FieldInfo } from './ForgeExecutor.js';
import { madeIn, onceEach, type DatesOrg, type MovedDates } from './movedDates.js';
import { TARGET_WRITES } from './targetWatch.js';

/** What it reads its target with, and the list it keeps the dates in. */
export interface DatedTarget {
  queryRecords(orgId: string, soql: string): Promise<Array<Record<string, unknown>>>;
  describeFields(
    orgId: string,
    objectApiName: string,
  ): Promise<ReadonlyArray<Pick<FieldInfo, 'name' | 'isReference' | 'referenceTo' | 'nillable'>>>;
  runningUser?(orgId: string): Promise<string | undefined>;
  /** The dates a run moves in an org; not given for a rehearsal, which leaves the org as it was. */
  datesOf?: (orgId: string) => MovedDates;
}

/** The run under way, and the org it writes to. */
export interface RunUnderWay {
  /** The org, as its writes name it. */
  orgId: string;
  dates: MovedDates;
  org: DatesOrg;
}

export class CloneDates {
  private run?: RunUnderWay;

  /** @param gone - Whether the target takes nothing more: it is asked nothing then. */
  constructor(private readonly gone: () => boolean) {}

  /** Begin a run into `orgId`, or one that writes nothing when no `target` is given. */
  begin(target: DatedTarget | undefined, orgId: string): void {
    const dates = target?.datesOf?.(orgId);
    this.run = target && dates ? { orgId, dates, org: orgOf(target, orgId) } : undefined;
  }

  /** The requests its reads take, for the gate of the run under way, by the objects it is told of. */
  readsAtMost(
    objects: ReadonlyArray<{ rows: readonly unknown[]; counted?: { rows: number } }>,
  ): number {
    const rows = objects.map((object) => ({ rows: object.counted?.rows ?? object.rows.length }));
    return this.run?.dates.readsAtMost(rows) ?? 0;
  }

  /** `deps`, each write of theirs to the target of the run under way read before and after. */
  watching<D extends object>(deps: D): D {
    return datedWrites(deps, () => (this.gone() ? undefined : this.run));
  }
}

/**
 * `deps`, whose writes name the org, the object and then its records — a
 * clone's, or those that copy the files of a sync —, each to the org of
 * `runOf` made with the dates it moves kept.
 */
export function datedWrites<D extends object>(deps: D, runOf: () => RunUnderWay | undefined): D {
  return new Proxy(deps, {
    get: (target, property, receiver) => {
      const value: unknown = Reflect.get(target, property, receiver);
      if (!TARGET_WRITES.has(property) || typeof value !== 'function') return value;
      return (...args: unknown[]): Promise<unknown> => {
        const send = async (): Promise<unknown> => Reflect.apply(value, target, args) as unknown;
        const [orgId, objectApiName] = args;
        const run = runOf();
        if (!run || orgId !== run.orgId || typeof objectApiName !== 'string') return send();
        const rows = args.slice(2).flat().filter(isRow);
        return run.dates.around(run.org, { objectApiName, does: 'write', rows }, send, madeByCall);
      };
    },
  });
}

/** The ids of the records a call made, whichever write answered. */
function madeByCall(answer: unknown): string[] {
  return madeIn(isRow(answer) && 'answers' in answer ? answer.answers : answer);
}

/** The target as the dates are read of it, each object described once and its user asked once. */
function orgOf(target: DatedTarget, orgId: string): DatesOrg {
  return onceEach({
    query: async (soql) => {
      const records = await target.queryRecords(orgId, soql);
      return { totalSize: records.length, records };
    },
    describe: async (objectApiName) => ({
      fields: (await target.describeFields(orgId, objectApiName)).map(
        ({ name, isReference, referenceTo, nillable }) => ({
          name,
          type: isReference ? 'reference' : 'string',
          referenceTo: referenceTo ?? [],
          // A lookup a record may not go without is taken for its master.
          cascadeDelete: isReference && nillable === false,
        }),
      ),
    }),
    userId: async () => {
      const user = await target.runningUser?.(orgId);
      if (user === undefined) throw new Error('Who the run writes as is not known.');
      return user;
    },
  });
}

function isRow(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

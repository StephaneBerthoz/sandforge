/**
 * What the purge of a reload keeps because of a record it left in the target.
 *
 * A delete that waited to go again leaves the record someone changed meanwhile
 * (`changedSinceSent.ts`). The purge went on to what that record hangs from,
 * children first, and the target deleted the record with it; and sent again
 * as one the target had refused, the record went with their change. So it is
 * not sent again, and what it hangs from stays (`keptAbove.ts`).
 */

import { leftWithWhatItHangsFrom } from '../../core/common/changedSinceSent.js';
import type { RecordsToGo } from '../../core/removal/changesAhead.js';
import { KeptAbove } from '../../core/removal/keptAbove.js';
import type { OperationOutcome } from '../sync/DataSync.js';
import type { PurgeReport, TargetOrgAccess } from './loadTypes.js';

type PurgeFailure = PurgeReport['failures'][number];

/**
 * Per object, how many of `residuals` a purge has yet to delete: none of one
 * it deactivates in place of deleting it, nor of those `settled` by key.
 */
export function residualsToGo(
  residuals: ReadonlyMap<string, readonly string[]>,
  settled: ReadonlySet<string>,
  deactivated: Readonly<Record<string, string>> | undefined,
): RecordsToGo {
  return new Map(
    [...residuals].map(([name, ids]) => [
      name,
      deactivated?.[name] === undefined
        ? ids.filter((id) => !settled.has(id.slice(0, 15))).length
        : 0,
    ]),
  );
}

/** See the module's comment. */
export class PurgeKept {
  private readonly above: KeptAbove;
  private readonly changed = new Set<string>();

  constructor(
    access: Pick<TargetOrgAccess, 'query' | 'describe' | 'describeGlobal'>,
    orgId: string,
  ) {
    this.above = new KeptAbove({
      query: async (soql) => {
        const records = await access.query(orgId, soql);
        return { totalSize: records.length, records };
      },
      describe: async (name) => {
        const { fields, cascadeChildren = [] } = await access.describe(orgId, name);
        return {
          fields,
          childRelationships: cascadeChildren.map((child) => ({ ...child, cascadeDelete: true })),
        };
      },
      describeGlobal: async () => {
        if (!access.describeGlobal) throw new Error('its list of objects was not read');
        return access.describeGlobal(orgId);
      },
    });
  }

  /** Of `ids`, those the purge may send; each it keeps for another is told to `keep`, with why. */
  sendable(objectApiName: string, ids: string[], keep: (failure: PurgeFailure) => void): string[] {
    return ids.filter((recordId) => {
      if (this.changed.has(recordId)) return false;
      const reason = this.above.reasonOf(recordId);
      if (reason !== undefined) keep({ objectApiName, recordId, errors: [reason] });
      return reason === undefined;
    });
  }

  /** Told what the target answered of `ids`: what those left as changed hang from stays too. */
  async answered(
    objectApiName: string,
    ids: readonly string[],
    outcomes: readonly OperationOutcome[],
  ): Promise<void> {
    const left = ids.filter((_, at) => leftWithWhatItHangsFrom(outcomes[at]?.errors));
    for (const id of left) this.changed.add(id);
    if (left.length > 0) await this.above.leave(objectApiName, left);
  }
}

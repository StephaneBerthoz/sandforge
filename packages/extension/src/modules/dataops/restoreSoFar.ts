import type { AuditObjectCounts } from '@sandforge/shared';
import { emptyCounts } from '../audit/auditTrail.js';
import type { RestoreEnding } from './restoreEnded.js';

/**
 * What a restore wrote back, counted batch by batch, for one that breaks
 * before its end: it answers no counts, and its error alone would leave which
 * objects hold the backup's values again unsaid, to the page and to the trail.
 */
export class RestoreSoFar {
  private readonly held = new Map<string, number>();
  private underWay: AuditObjectCounts | undefined;

  /**
   * A batch the org answered.
   *
   * @param saved - The rows it said it saved.
   * @param notHeld - Those of them it holds otherwise once read again.
   * @param failed - The rows it refused.
   */
  batch(objectApiName: string, saved: number, notHeld: number, failed: number): void {
    this.held.set(objectApiName, (this.held.get(objectApiName) ?? 0) + saved - notHeld);
    this.underWay ??= emptyCounts(objectApiName);
    this.underWay.updated += saved;
    this.underWay.failed += failed;
  }

  /** The object under way ended: the caller counts it from now on. */
  ended(): void {
    this.underWay = undefined;
  }

  /** `counts`, with what the batches of the object it broke in wrote. */
  withUnderWay(counts: readonly AuditObjectCounts[]): AuditObjectCounts[] {
    const under = this.underWay;
    if (under === undefined) return [...counts];
    const at = counts.findIndex(({ objectApiName }) => objectApiName === under.objectApiName);
    if (at < 0) return [...counts, under];
    return counts.map((count, place) =>
      place === at
        ? {
            ...count,
            updated: count.updated + under.updated,
            failed: count.failed + under.failed,
          }
        : count,
    );
  }

  /**
   * What it had written back before it broke, and that the same restore
   * writes the rest: the sentence of the log, and the same by code for the
   * page. An empty one, and no code, when the org had taken no record.
   */
  said(): { sentence: string; notice: RestoreEnding['notices'][number] } {
    const written = [...this.held].filter(([, records]) => records > 0);
    if (written.length === 0) return { sentence: '', notice: {} };
    const count = written.reduce((sum, [, records]) => sum + records, 0);
    const objects = written.map(([name, records]) => `${name} (${records})`).join(', ');
    return {
      sentence:
        `It had written back ${count.toLocaleString('en-US')} record(s) before it stopped: ` +
        `${objects}. The same restore, run again, writes back the rest.`,
      notice: { code: 'RESTORE_BROKE_AFTER', params: { count, formatted: count, objects } },
    };
  }
}

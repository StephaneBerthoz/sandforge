/**
 * Where a Sync that writes stands: the object under way, its place among the
 * run's, and how many of its records went. Told of what the run knows already
 * -- the rows its gate counted, the calls the target answered, what the org
 * says of the job under way -- so nothing more is asked of either org.
 */

import type { OperationObjectUnderWay, SyncObjectConfig } from '@sandforge/shared';
import type { WriterCalls } from './BulkDataWriter.js';

/** An object of the run, as it begins. */
export interface SyncObjectBegun {
  readonly objectApiName: string;
  readonly operation: SyncObjectConfig['operation'];
  /** Its place among the objects the run goes over, from 1, and how many they are. */
  readonly at: number;
  readonly of: number;
  /** The source's records the run counted before its first write, when it counted them. */
  readonly rows?: number;
}

/** What a run says of where it stands. */
export interface SyncProgressSaid {
  readonly percentage: number;
  readonly processed: number;
  readonly total: number;
  readonly label: string;
  readonly object?: OperationObjectUnderWay;
}

/** A Bulk API job under way, as the writer names it: its operation, then its object. */
const JOB_UNDER_WAY = /^(?:Bulk|Streaming) (\w+) (\w+)$/;

/** Where a run stands, told object by object and call by call. */
export class SyncRunProgress {
  private object: OperationObjectUnderWay | undefined;
  private inserts = false;
  /** The object's records in the calls the target answered. */
  private answered = 0;
  /** The last share said: an object that begins, or a call answered, moves the bar no further. */
  private percentage = 0;

  /** @param say - Posts where the run stands. */
  constructor(private readonly say: (said: SyncProgressSaid) => void) {}

  /** An object begins: none of its records went yet. */
  begin({ objectApiName, operation, at, of, rows }: SyncObjectBegun): void {
    this.object = { apiName: objectApiName, at, of, sent: 0, ...(rows ? { rows } : {}) };
    this.inserts = operation === 'insert';
    this.answered = 0;
    this.sayStanding();
  }

  /** What the run says of itself, with the object under way beside it. */
  step(percentage: number, processed: number, total: number, label: string): void {
    this.percentage = percentage;
    const [, operation = '', objectName = ''] = JOB_UNDER_WAY.exec(label) ?? [];
    if (this.counts(objectName, operation)) this.sentUpTo(this.answered + processed);
    this.say({ percentage, processed, total, label, ...this.withObject() });
  }

  /** The run's own account of its calls, each one answered told here too. */
  over(calls: WriterCalls): WriterCalls {
    return {
      ...calls,
      answered: (...told) => {
        // Whole, the records a job matched to no row included: the run's file names them.
        calls.answered(...told);
        const [objectName, operation, outcomes, at] = told;
        // Rows sent again were counted when they first went.
        if (at !== undefined || !this.counts(objectName, operation)) return;
        this.answered += outcomes.length;
        this.sentUpTo(this.answered);
        this.sayStanding();
      },
    };
  }

  /**
   * Whether a call sends records of the object under way for the first time:
   * the update that follows an insert fills in the lookups of records already
   * counted.
   */
  private counts(objectName: string, operation: string): boolean {
    return this.object?.apiName === objectName && !(this.inserts && operation === 'update');
  }

  private sentUpTo(sent: number): void {
    if (!this.object) return;
    const most = this.object.rows ?? sent;
    this.object = { ...this.object, sent: Math.max(this.object.sent, Math.min(sent, most)) };
  }

  private sayStanding(): void {
    if (!this.object) return;
    const { apiName, at, of, sent, rows } = this.object;
    this.say({
      percentage: this.percentage,
      processed: sent,
      total: rows ?? sent,
      label: `Syncing ${apiName} (${at} of ${of})`,
      ...this.withObject(),
    });
  }

  private withObject(): { object?: OperationObjectUnderWay } {
    return this.object ? { object: this.object } : {};
  }
}

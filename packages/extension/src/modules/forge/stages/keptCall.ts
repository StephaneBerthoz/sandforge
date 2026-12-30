/**
 * The insert of one record, a parent an expansion copies or a file, kept in
 * the run's journal from before it goes until it is settled
 * (`InsertCallJournal`).
 *
 * One that never reached the target goes again after some seconds
 * (`unreachedCalls.ts`), and how long the org may run a call counts from the
 * moment it went: it is kept anew each time, as a row's is.
 */

import { tellingSendsAgain } from '../../../core/engine/sameSentTwice.js';
import type { InsertCallJournal } from './BatchWriter.js';

export class KeptCall {
  private id: string | undefined;

  /**
   * @param calls - The run's journal; without one, nothing is kept.
   * @param objectApiName - The object of the record.
   * @param row - What the call is kept by: see `InsertCallJournal.sending`.
   */
  constructor(
    private readonly calls: InsertCallJournal | undefined,
    private readonly objectApiName: string,
    private readonly row: Parameters<InsertCallJournal['sending']>[1][number],
  ) {
    this.id = this.keep();
  }

  /** Send it: each time it goes again, it is kept anew. */
  through<Answer>(send: () => Promise<Answer>): Promise<Answer> {
    return tellingSendsAgain(() => this.goesAgain(), send);
  }

  /** It goes again now: the call before it wrote nothing. */
  goesAgain(): void {
    const again = this.keep();
    this.answered();
    this.id = again;
  }

  /** Close it: what it created is kept, or it wrote nothing. */
  answered(): void {
    if (this.id !== undefined) this.calls?.answered(this.id);
    this.id = undefined;
  }

  private keep(): string | undefined {
    return this.calls?.sending(this.objectApiName, [this.row]);
  }
}

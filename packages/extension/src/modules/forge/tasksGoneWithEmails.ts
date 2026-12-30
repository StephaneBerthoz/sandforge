/**
 * The tasks a removal deletes with the emails that name them.
 *
 * Salesforce deletes the task an email names with the email, and answers the
 * delete of the task sent after it as that of a record gone already. Counted
 * so, a removal of an email and its two tasks said one deleted and one gone
 * already, as if someone had deleted it, where nobody else had touched the
 * org.
 */

import { EMAIL_MESSAGE, TASK } from '../../core/common/platformRecords.js';

const keyOf = (id: string): string => id.slice(0, 15);

/** Of one removal, the tasks of it that go with an email of it, told as its deletes are answered. */
export class TasksGoneWithEmails {
  /** By the key of an email about to go, that of the task of the removal it names. */
  private readonly named = new Map<string, string>();
  /** The tasks whose email the removal deleted, not answered for yet. */
  private readonly gone = new Set<string>();

  /** Be told the task of the removal an email about to go names. */
  names(email: string, task: string): void {
    this.named.set(keyOf(email), keyOf(task));
  }

  /**
   * Whether the removal deleted a record it sent, which the org answered
   * `deleted` or gone already: the task of an email it deleted is its own.
   */
  deletedByIt(objectApiName: string, id: string, deleted: boolean): boolean {
    const key = keyOf(id);
    if (objectApiName === TASK) return this.gone.delete(key) || deleted;
    const task = objectApiName === EMAIL_MESSAGE ? this.named.get(key) : undefined;
    if (task !== undefined) {
      this.named.delete(key);
      if (deleted) this.gone.add(task);
    }
    return deleted;
  }
}

/**
 * The addresses of the emails and of the people a dry run would write, as it
 * would send them: what tells it which relations of emails the run would leave
 * out.
 *
 * The target takes no relation of an address its email does not hold
 * (`settleEmailRelations`), and a run asks it, once the emails are in. A dry
 * run writes none, and counted every relation as written: that of a clone told
 * to leave out `EmailMessage.ToAddress` announced nine relations and the run
 * wrote five.
 */

import { listsOnly } from './emailRelations.js';
import { EMAIL_MESSAGE } from './platformRecords.js';

/** The objects a relation names somebody of, and goes by the `Email` of. */
const PEOPLE: ReadonlySet<string> = new Set(['Contact', 'Lead', 'User']);

/** A Salesforce id: the two lengths of one name the same record by its first fifteen characters. */
const SALESFORCE_ID = /^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/;

const keyOf = (id: string): string => (SALESFORCE_ID.test(id) ? id.slice(0, 15) : id);

export class EmailsAsSent {
  private readonly emails = new Map<string, Readonly<Record<string, unknown>>>();
  private readonly people = new Map<string, string>();

  /**
   * Remember what a record the run would create holds of it.
   *
   * @param id - What the relations name it by: the id the dry run gives it.
   * @param sent - The record as the run would send it, without what it leaves out.
   */
  note(objectApiName: string, id: string, sent: Readonly<Record<string, unknown>>): void {
    if (objectApiName === EMAIL_MESSAGE) this.emails.set(keyOf(id), listsOnly(sent));
    if (!PEOPLE.has(objectApiName)) return;
    const email = sent['Email'];
    this.people.set(keyOf(id), typeof email === 'string' ? email : '');
  }

  /** The lists of addresses of the email of `id`, by field; nothing of one the run would not create. */
  listsOf(id: string): Readonly<Record<string, unknown>> | undefined {
    return this.emails.get(keyOf(id));
  }

  /** The `Email` of the record of `id`, blank when it has none; nothing of one the run would not create. */
  addressOf(id: string): string | undefined {
    return this.people.get(keyOf(id));
  }
}

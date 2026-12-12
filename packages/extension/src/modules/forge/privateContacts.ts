/**
 * The contacts a Forge run sends without their account, and the relations of
 * theirs it holds back: a contact without an account is private, and
 * Salesforce takes no relation of a private contact to an account.
 *
 * Run for real, a clone of an account read the contact one of its relations
 * named, whose own account was outside the clone: the contact went in with the
 * lookup empty, and the target refused the relation, "INVALID_CROSS_REFERENCE_KEY:
 * You can't associate a private contact with an account". Its dry run had said
 * "Simulated AccountContactRelation: 1 would be inserted, 0 failed" and found
 * no gap.
 *
 * The relation is held back before the write, by the step that holds back the
 * rows the run cannot write (`rowsWithoutTheirParent` and its like), which a
 * simulation goes through as a run does: the dry run and the run hold back the
 * same rows, count them as failed, and say why in the same words. A simulation
 * also lists them among its gaps.
 *
 * Only a contact whose account the run never wrote is held to be private: the
 * contact the run sends before its account, one it writes later, is given it
 * by the update that follows that account's write, before the relations, in a
 * run that reads every object before it writes one. A run that writes each
 * object as it reads it gives it only once every object is written, and sends
 * the relations of such a contact while it is still private: not held back.
 */

import type { FoundGap } from './stages/SimulationGaps.js';
import type { CleanedRecord } from './stages/RecordCleaner.js';
import { ACCOUNT, ACCOUNT_CONTACT_RELATION, CONTACT } from '../../core/common/platformRecords.js';

/** The lookup of a contact at its account, which a private contact goes without. */
const ACCOUNT_OF_A_CONTACT = 'AccountId';

/** The lookup of a relation at its contact. */
const CONTACT_OF_A_RELATION = 'ContactId';

/** What the target answers to the relation of a private contact, in its words. */
export const PRIVATE_CONTACT_REFUSAL =
  "INVALID_CROSS_REFERENCE_KEY: You can't associate a private contact with an account";

/**
 * Why a relation of a contact sent without its account is not written, as
 * its sample says it after "Not written: ": the same in a dry run and a run.
 * The account outside the clone, the way to write the relation is to add it.
 */
export const PRIVATE_CONTACT_REASON =
  `its contact goes in without its account, the ${ACCOUNT} its ${ACCOUNT_OF_A_CONTACT} ` +
  'names being outside the clone, and the target refuses the relation of a contact without ' +
  `an account (${PRIVATE_CONTACT_REFUSAL}). Add that account to the clone.`;

/** The same, of an account the run read and did not write: held back, or refused. */
export const PRIVATE_CONTACT_UNWRITTEN_REASON =
  `its contact goes in without its account, the ${ACCOUNT} its ${ACCOUNT_OF_A_CONTACT} ` +
  'names being one this run read and did not write, and the target refuses the relation of a ' +
  `contact without an account (${PRIVATE_CONTACT_REFUSAL}).`;

/** Whether a row held back is the relation of a contact sent without its account. */
function ofAPrivateContact(entry: HeldRelation): boolean {
  return (
    entry.reason === PRIVATE_CONTACT_REASON || entry.reason === PRIVATE_CONTACT_UNWRITTEN_REASON
  );
}

/** Why a line says the relations of contacts sent without their account were held back. */
export const OF_A_PRIVATE_CONTACT = 'held back, their contact going in without its account';

/** A row held back before the write, as the step that holds them back keeps it. */
export interface HeldRelation {
  field: string;
  parentObject: string;
  reason?: string;
}

/** What tells whether a record was written by the run, in this part. */
export interface RunWrites {
  /** The target's id of a source record the run wrote or linked, none otherwise. */
  get(sourceId: string): string | undefined;
  /** Whether the run created that record in this part: neither linked nor upserted. */
  isCreated(sourceId: string): boolean;
}

/** A source id as two orgs' reads may give it: by its first 15 characters. */
function idKey(id: string): string {
  return id.slice(0, 15);
}

/** One for every relation of a contact sent without its account, held back. */
export class PrivateContacts {
  /** By the contact's source id, the account its row named, which it was sent without. */
  private readonly sentWithout = new Map<string, string>();

  /**
   * Note, of the rows of `objectApiName` as the write sends them, the contacts
   * that go without the account their row named. A row that named none is
   * private in the source, which held no relation of it.
   *
   * @param payloads - The rows as sent, index-aligned with `cleaned`.
   */
  note(
    objectApiName: string,
    cleaned: readonly Pick<CleanedRecord, 'source'>[],
    payloads: readonly Record<string, unknown>[],
  ): void {
    if (objectApiName !== CONTACT) return;
    cleaned.forEach(({ source }, index) => {
      const contact = source['Id'];
      const account = source[ACCOUNT_OF_A_CONTACT];
      if (typeof contact !== 'string' || typeof account !== 'string' || account === '') return;
      const sent = payloads[index]?.[ACCOUNT_OF_A_CONTACT];
      if (typeof sent === 'string' && sent !== '') this.sentWithout.delete(idKey(contact));
      else this.sentWithout.set(idKey(contact), account);
    });
  }

  /**
   * Of the rows of `objectApiName` about to be written, by their index, the
   * relations whose contact the run created without its account, that
   * account never written by the run: each held back with why. A simulation
   * counts them among its gaps.
   *
   * @param rows - The rows as read.
   * @param run - What the run wrote (`remapper`) and read (`idsRead`), and
   *   where a simulation counts what the target would refuse (`gaps`, none
   *   for a run).
   */
  held(
    objectApiName: string,
    rows: readonly Record<string, unknown>[],
    run: {
      remapper: RunWrites;
      idsRead: { has(sourceId: string): boolean };
      gaps: { add(found: FoundGap): void } | null;
    },
  ): Map<number, HeldRelation> {
    const held = new Map<number, HeldRelation>();
    if (objectApiName !== ACCOUNT_CONTACT_RELATION || this.sentWithout.size === 0) return held;
    rows.forEach((row, index) => {
      const contact = row[CONTACT_OF_A_RELATION];
      if (typeof contact !== 'string' || contact === '') return;
      const account = this.sentWithout.get(idKey(contact));
      if (account === undefined || !run.remapper.isCreated(contact)) return;
      if (run.remapper.get(account) !== undefined) return;
      held.set(index, {
        field: CONTACT_OF_A_RELATION,
        parentObject: CONTACT,
        reason: run.idsRead.has(account)
          ? PRIVATE_CONTACT_UNWRITTEN_REASON
          : PRIVATE_CONTACT_REASON,
      });
    });
    if (held.size > 0) {
      const outside = [...held.values()].some((entry) => entry.reason === PRIVATE_CONTACT_REASON);
      run.gaps?.add({
        kind: 'private_contact',
        severity: 'blocking',
        objectApiName,
        field: CONTACT_OF_A_RELATION,
        rows: held.size,
        ...(outside ? { detail: { addToTheClone: ACCOUNT } } : {}),
        decisions: ['exclude_object', 'ignore'],
      });
    }
    return held;
  }
}

/**
 * The rows held back for want of their parent, as a line says them: those of
 * contacts sent without their account apart, each reason with how many it
 * holds back. None when there are none.
 *
 * @param wantOfTheirParent - How a line says the others.
 */
export function heldByTheirWhy(
  held: Iterable<HeldRelation>,
  wantOfTheirParent: string,
): Array<{ count: number; why: string }> {
  let parents = 0;
  let privateContacts = 0;
  for (const entry of held) {
    if (ofAPrivateContact(entry)) privateContacts++;
    else parents++;
  }
  return [
    ...(parents > 0 ? [{ count: parents, why: wantOfTheirParent }] : []),
    ...(privateContacts > 0 ? [{ count: privateContacts, why: OF_A_PRIVATE_CONTACT }] : []),
  ];
}

/**
 * Why every row of an object was held back before its write, as the line that
 * ends it says it: for want of their parent, as a relation of a contact sent
 * without its account, or both.
 */
export function everyRecordHeldBack(held: Iterable<HeldRelation>): string {
  const reasons = new Set([...held].map(ofAPrivateContact));
  const parents = 'points at a parent this run did not write';
  const privateContact =
    'is a relation of a contact the run sends without its account, which the target refuses';
  if (!reasons.has(true)) return `every record ${parents}.`;
  if (!reasons.has(false)) return `every record ${privateContact}.`;
  return `every record ${parents}, or ${privateContact}.`;
}

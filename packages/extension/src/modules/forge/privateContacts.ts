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
 * - A contact the run created is private when it went without the account its
 *   row named and the run never wrote that account: the contact the run sends
 *   before its account, one it writes later, is given it by the update that
 *   follows that account's write, before the relations, in a run that reads
 *   every object before it writes one. A run that writes each object as it
 *   reads it gives it only once every object is written, and sends the
 *   relations of such a contact while it is still private: not held back.
 * - A contact the run linked to a record the target held, or wrote over by an
 *   upsert, is the target's record: the run asks the target whether it has an
 *   account, once for the node. Run twice, a clone linked its contact to the
 *   copy without an account the first run had left, and the target refused
 *   the relation the dry run had said it would insert. A simulation, whose
 *   ids are its own, asks by the unique value it linked the contact by, and
 *   knows the copies it counted created; it counts an upsert's rows inserted,
 *   as it counts them everywhere, and holds their relations so.
 * - A contact an earlier part of a run taken up created is neither known nor
 *   asked: its relations go as they did, for the target to answer.
 * - The run writes no relation: nothing is kept.
 */

import type { ForgeGraphNode } from '@sandforge/shared';
import type { FoundGap } from './stages/SimulationGaps.js';
import type { CleanedRecord } from './stages/RecordCleaner.js';
import { ACCOUNT, ACCOUNT_CONTACT_RELATION, CONTACT } from '../../core/common/platformRecords.js';
import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';
import { idLists } from '../dataops/RecordRemoval.js';

/** The lookup of a contact at its account, which a private contact goes without. */
const ACCOUNT_OF_A_CONTACT = 'AccountId';

/** The lookup of a relation at its contact. */
const CONTACT_OF_A_RELATION = 'ContactId';

/** What the target answers to the relation of a private contact, in its words. */
export const PRIVATE_CONTACT_REFUSAL =
  "INVALID_CROSS_REFERENCE_KEY: You can't associate a private contact with an account";

/**
 * The most contacts a run remembers of each kind — sent without their account,
 * linked by a value — as `DistinctPseudonyms` bounds its own memory: a map of
 * more than 2^24 entries throws. A contact past it is not remembered, and its
 * relations go as they did before this was kept.
 */
const REMEMBERED = 1 << 20;

/** The ids a read of the target asks at once, as the run asks unique values (`uniqueValueGaps`). */
const IDS_PER_READ = 200;

/**
 * Why a relation of a contact sent without its account is not written, as
 * its sample says it after "Not written: ": the same in a dry run and a run.
 * The account outside the clone, the way to write the relation is to add it.
 */
export function outsideTheCloneReason(account: string): string {
  return (
    `its contact goes in without its account, the ${ACCOUNT} ${account} its ` +
    `${ACCOUNT_OF_A_CONTACT} names being outside the clone, and the target refuses the ` +
    `relation of a contact without an account (${PRIVATE_CONTACT_REFUSAL}). Add that account ` +
    'to the clone.'
  );
}

/** The same, of an account the run read and did not write: held back, or refused. */
export function notWrittenReason(account: string): string {
  return (
    `its contact goes in without its account, the ${ACCOUNT} ${account} its ` +
    `${ACCOUNT_OF_A_CONTACT} names being one this run read and did not write, and the target ` +
    `refuses the relation of a contact without an account (${PRIVATE_CONTACT_REFUSAL}).`
  );
}

/**
 * The same, of a contact the target held already, which the run linked the
 * row to or wrote over: nothing the run writes gives it an account.
 */
export function heldWithoutAccountReason(contact: string): string {
  return (
    `its contact is one the target held already, ${contact}, which has no account, and the ` +
    `target refuses the relation of a contact without an account (${PRIVATE_CONTACT_REFUSAL}). ` +
    "Give the target's contact an account first."
  );
}

/** Why a line says the relations of contacts without an account were held back. */
export const OF_A_PRIVATE_CONTACT = 'held back, their contact going in without an account';

/** A row held back before the write, as the step that holds them back keeps it. */
export interface HeldRelation {
  field: string;
  parentObject: string;
  reason?: string;
  /** Set on the relation of a contact without an account: said apart on the line. */
  ofAPrivateContact?: true;
}

/** What tells whether a record was written by the run, in this part. */
export interface RunWrites {
  /** The target's id of a source record the run wrote or linked, none otherwise. */
  get(sourceId: string): string | undefined;
  /** Whether the run created that record in this part: neither linked nor upserted. */
  isCreated(sourceId: string): boolean;
  /** Whether the run created it, in this part or in an earlier one it takes up. */
  wasCreated(sourceId: string): boolean;
}

/** A source id as two orgs' reads may give it: by its first 15 characters. */
function idKey(id: string): string {
  return id.slice(0, 15);
}

/** Whether a row read holds an account in its `AccountId`. */
function hasAnAccount(row: Readonly<Record<string, unknown>>): boolean {
  const account = row[ACCOUNT_OF_A_CONTACT];
  return typeof account === 'string' && account !== '';
}

/** One for every relation of a contact without an account, held back. */
export class PrivateContacts {
  /** By the contact's source id, it and the account its row named, which it was sent without. */
  private readonly sentWithout = new Map<string, { contact: string; account: string }>();
  /** By the contact's source id, the unique value a simulation linked it by. */
  private readonly linkedBy = new Map<string, { field: string; value: string }>();
  /** Whether the run writes relations: nothing is kept otherwise. */
  private readonly relationsWritten: boolean;

  /**
   * @param graph - The graph the run writes.
   * @param target - What reads the target, and the target's org.
   */
  constructor(
    graph: { readonly nodes: readonly Pick<ForgeGraphNode, 'objectApiName' | 'included'>[] },
    private readonly target: {
      queryRecords(orgId: string, soql: string): Promise<Record<string, unknown>[]>;
    },
    private readonly targetOrgId: string,
  ) {
    this.relationsWritten = graph.nodes.some(
      (node) => node.included && node.objectApiName === ACCOUNT_CONTACT_RELATION,
    );
  }

  /**
   * Note, of the rows of `node` as the write sends them, the contacts that go
   * without the account their row named — a row that named none is private
   * in the source, which held no relation of it —, and those a simulation
   * links by a unique value the target holds.
   *
   * @param payloads - The rows as sent, index-aligned with `cleaned`.
   * @param linkedByTheirValue - Of a simulation, the payloads it links by a
   *   unique value the target holds, and the field (`uniqueValueGaps`).
   */
  note(
    node: Pick<ForgeGraphNode, 'objectApiName'>,
    cleaned: readonly Pick<CleanedRecord, 'source'>[],
    payloads: readonly Record<string, unknown>[],
    linkedByTheirValue: ReadonlyMap<Record<string, unknown>, string> = new Map(),
  ): void {
    if (!this.relationsWritten || node.objectApiName !== CONTACT) return;
    cleaned.forEach(({ source }, index) => {
      const contact = source['Id'];
      if (typeof contact !== 'string') return;
      const payload = payloads[index] ?? {};
      const field = linkedByTheirValue.get(payload);
      const value = field === undefined ? undefined : payload[field];
      if (field !== undefined && typeof value === 'string' && this.linkedBy.size < REMEMBERED) {
        this.linkedBy.set(idKey(contact), { field, value });
      }
      const account = source[ACCOUNT_OF_A_CONTACT];
      if (typeof account !== 'string' || account === '') return;
      if (hasAnAccount(payload)) this.sentWithout.delete(idKey(contact));
      else if (this.sentWithout.size < REMEMBERED) {
        this.sentWithout.set(idKey(contact), { contact, account });
      }
    });
  }

  /**
   * Of the rows of `objectApiName` about to be written, by their index, the
   * relations whose contact is without an account in the target, each held
   * back with why: one the run created without an account it never wrote, or
   * one the target held, which the target says has none. A simulation counts
   * them among its gaps.
   *
   * @param rows - The rows as read.
   * @param run - What the run wrote (`remapper`) and read (`idsRead`), whether
   *   it simulates (`simulated`), and where a simulation counts what the
   *   target would refuse (`gaps`, none for a run).
   */
  async held(
    objectApiName: string,
    rows: readonly Record<string, unknown>[],
    run: {
      remapper: RunWrites;
      idsRead: { has(sourceId: string): boolean };
      simulated: unknown;
      gaps: { add(found: FoundGap): void } | null;
    },
  ): Promise<Map<number, HeldRelation>> {
    const held = new Map<number, HeldRelation>();
    if (objectApiName !== ACCOUNT_CONTACT_RELATION) return held;
    const { remapper } = run;
    /**
     * The accounts the copies the run created without one name, by the copy's
     * target id, whole: a simulation's ids differ in their last characters.
     */
    const copies = new Map<string, string>();
    for (const { contact, account } of this.sentWithout.values()) {
      const copy = remapper.get(contact);
      if (
        copy !== undefined &&
        remapper.isCreated(contact) &&
        remapper.get(account) === undefined
      ) {
        copies.set(copy, account);
      }
    }
    /** The accounts outside the clone, and the target's contacts without one, the rows name. */
    const toAdd = new Set<string>();
    const ofTheTarget = new Set<string>();
    /** The rows whose contact is the target's record, by the index of the row. */
    const asked = new Map<number, string>();
    rows.forEach((row, index) => {
      const contact = row[CONTACT_OF_A_RELATION];
      if (typeof contact !== 'string' || contact === '') return;
      const copy = remapper.get(contact);
      if (copy === undefined) return;
      const account = copies.get(copy);
      if (account === undefined) {
        if (!remapper.wasCreated(contact)) asked.set(index, contact);
        return;
      }
      if (run.idsRead.has(account)) {
        held.set(index, heldFor(notWrittenReason(account)));
        return;
      }
      toAdd.add(account);
      held.set(index, heldFor(outsideTheCloneReason(account)));
    });
    const without = await this.heldByTheTarget([...new Set(asked.values())], run);
    for (const [index, contact] of asked) {
      const record = without.get(idKey(contact));
      if (record === undefined) continue;
      ofTheTarget.add(record);
      held.set(index, heldFor(heldWithoutAccountReason(record)));
    }
    if (held.size > 0) {
      run.gaps?.add({
        kind: 'private_contact',
        severity: 'blocking',
        objectApiName,
        field: CONTACT_OF_A_RELATION,
        rows: held.size,
        ...(toAdd.size + ofTheTarget.size > 0
          ? {
              detail: {
                ...(toAdd.size > 0 ? { accountsToAdd: toAdd.size } : {}),
                ...(ofTheTarget.size > 0 ? { targetContactsWithoutAccount: ofTheTarget.size } : {}),
              },
            }
          : {}),
        decisions: ['exclude_object', 'ignore'],
      });
    }
    return held;
  }

  /**
   * Of `contacts`, the source contacts the run linked or wrote over, those the
   * target holds without an account, with the target's id of each, by the
   * source id. Asked by the target's id; of a simulation, by the unique value
   * it linked the contact by — one it did not link by a value, it knows
   * nothing of. A read the target refuses says none: the relation goes as it
   * did, for the target to answer.
   */
  private async heldByTheTarget(
    contacts: readonly string[],
    run: { remapper: RunWrites; simulated: unknown },
  ): Promise<Map<string, string>> {
    const without = new Map<string, string>();
    /** Per field asked by, the source contact of each value asked, by how a row read matches it. */
    const askedBy = new Map<string, { asked: string[]; contactOf: Map<string, string> }>();
    for (const contact of contacts) {
      const linked = run.simulated ? this.linkedBy.get(idKey(contact)) : undefined;
      const field = run.simulated ? linked?.field : 'Id';
      const asked = run.simulated ? linked?.value : run.remapper.get(contact);
      if (field === undefined || asked === undefined) continue;
      const by = askedBy.get(field) ?? { asked: [], contactOf: new Map<string, string>() };
      by.asked.push(asked);
      by.contactOf.set(matchOf(field, asked), contact);
      askedBy.set(field, by);
    }
    try {
      for (const [field, { asked, contactOf }] of askedBy) {
        const column = assertSoqlIdentifier(field);
        const selected = field === 'Id' ? 'Id' : `Id, ${column}`;
        for (const list of idLists(asked, IDS_PER_READ)) {
          const read = await this.target.queryRecords(
            this.targetOrgId,
            `SELECT ${selected}, ${ACCOUNT_OF_A_CONTACT} FROM ${CONTACT} WHERE ${column} IN (${list})`,
          );
          for (const row of read) {
            const value = row[field];
            if (typeof value !== 'string' || hasAnAccount(row)) continue;
            const contact = contactOf.get(matchOf(field, value));
            if (contact !== undefined) without.set(idKey(contact), String(row['Id']));
          }
        }
      }
    } catch {
      return new Map();
    }
    return without;
  }
}

/**
 * How a row read matches what was asked: an id by its first 15 characters,
 * a unique value whatever its case, as the target compares it unless the
 * field tells case apart.
 */
function matchOf(field: string, value: string): string {
  return field === 'Id' ? idKey(value) : value.toLowerCase();
}

/** A relation held back for its contact, with why. */
function heldFor(reason: string): HeldRelation {
  return { field: CONTACT_OF_A_RELATION, parentObject: CONTACT, reason, ofAPrivateContact: true };
}

/**
 * The rows held back for want of their parent, as a line says them: those of
 * contacts without an account apart, each reason with how many it holds back.
 * None when there are none.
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
    if (entry.ofAPrivateContact === true) privateContacts++;
    else parents++;
  }
  return [
    ...(parents > 0 ? [{ count: parents, why: wantOfTheirParent }] : []),
    ...(privateContacts > 0 ? [{ count: privateContacts, why: OF_A_PRIVATE_CONTACT }] : []),
  ];
}

/**
 * Why every row of an object was held back before its write, as the line that
 * ends it says it: for want of their parent, as a relation of a contact
 * without an account, or both.
 */
export function everyRecordHeldBack(held: Iterable<HeldRelation>): string {
  const reasons = new Set([...held].map((entry) => entry.ofAPrivateContact === true));
  const parents = 'points at a parent this run did not write';
  const privateContact =
    'is a relation of a contact without an account in the target, which refuses it';
  if (!reasons.has(true)) return `every record ${parents}.`;
  if (!reasons.has(false)) return `every record ${privateContact}.`;
  return `every record ${parents}, or ${privateContact}.`;
}

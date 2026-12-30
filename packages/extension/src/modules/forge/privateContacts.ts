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
 *   reads it — a clone of whole tables — gives it only once every object is
 *   written, after the relations: its relations are held back too, in its
 *   dry run as in the run. A clone of whole tables from Contact, the account
 *   naming one of its contacts in a lookup, wrote the contacts first and had
 *   every relation refused, its dry run having said "3 would be inserted, 0
 *   failed"; the same rows cloned from the accounts' records went in.
 * - A contact the run linked to a record the target held, or wrote over by an
 *   upsert, is the target's record: the run asks the target whether it has an
 *   account, once for the node. Run twice, a clone linked its contact to the
 *   copy without an account the first run had left, and the target refused
 *   the relation the dry run had said it would insert. A simulation, whose
 *   ids are its own, asks by the unique value it linked the contact by, and
 *   knows the copies it counted created. It counts an upsert's rows created,
 *   and asks the target by the key the writer would upsert each by: run on a
 *   sandbox copied from the source, its dry run held back the relation of a
 *   contact the target held with its account, which the run sent.
 * - A page of relations is judged by its own rows: with a million contacts
 *   kept, each page took over a second, every one of them read again. The
 *   copies are indexed once, and only when a row names a contact the run
 *   linked.
 * - A contact an earlier part of a run taken up created is read again from the
 *   run's journal: the lookup at its account it went in without is owed
 *   there, and marked once filled in. One still owed is held as a contact of
 *   this part is. Not read, a run stopped after its contacts and taken up had
 *   its relations of contacts without an account sent, and refused. Past the
 *   bound of that read, one it did not keep is asked of the target, as a
 *   contact the run linked is.
 * - The run writes no relation: nothing is kept.
 */

import { FORGE_ROOTS_MAX, type ForgeGraphNode } from '@sandforge/shared';
import { ContactsLeftOut, type ContactsOfARun, type OrgsAsked } from './stages/contactsLeftOut.js';
import type { FoundGap } from './stages/SimulationGaps.js';
import type { CleanedRecord } from './stages/RecordCleaner.js';
import type { SimulatedContact } from './stages/DirectRelations.js';
import type { ExecutionObjectError } from './ForgeExecutor.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import {
  ACCOUNT,
  ACCOUNT_CONTACT_RELATION,
  CONTACT,
  type LeftToThePlatform,
} from '../../core/common/platformRecords.js';
import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';
import { idLists } from '../dataops/RecordRemoval.js';
import { uniqueValueKey } from './describeBounds.js';
import { OF_NOBODY_THERE } from './stages/usersInLookups.js';

/** The lookup of a contact at its account, which a private contact goes without. */
const ACCOUNT_OF_A_CONTACT = 'AccountId';

/** The pass that reads again the relations left to the platform, as its checkpoint is kept under. */
const ONCE_GIVEN = 'onceTheirAccountIsGiven';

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

/** How many Ids a reason names, the others counted. */
const IDS_SAID = 5;

/** The owed lookups a read of the journal takes at once: those of the second pass's pages. */
const OWED_PAGE = 2_000;

/** `ids` sorted, as a reason names them: the first few, and how many more. */
function named(ids: ReadonlySet<string>): string {
  const sorted = [...ids].sort();
  const said = sorted.slice(0, IDS_SAID).join(', ');
  return sorted.length > IDS_SAID ? `${said} and ${sorted.length - IDS_SAID} more` : said;
}

/**
 * Why the relations of contacts sent without their account are not written,
 * as their sample says it after "Not written: ": the same in a dry run and a
 * run, one sentence for the rows of one write, naming their accounts. The
 * accounts outside the clone, the way to write the relations is to add them.
 */
export function outsideTheCloneReason(accounts: ReadonlySet<string>): string {
  return (
    'its contact goes in without its account, outside the clone, and the target refuses the ' +
    `relation of a contact without an account (${PRIVATE_CONTACT_REFUSAL}). Add its ` +
    `${ACCOUNT} to the clone: ${named(accounts)}.`
  );
}

/**
 * The same, of contacts the run left out of the write for it, nothing else
 * that goes in naming them (`contactsLeftOut`).
 *
 * @param read - Whether the run read the accounts, and did not write them.
 */
export function contactLeftOutReason(accounts: ReadonlySet<string>, read = false): string {
  return (
    'its contact is outside the clone and so is the account of that contact, ' +
    (read ? 'which this run read and did not write, ' : '') +
    'and the target refuses the relation of a contact without an account ' +
    `(${PRIVATE_CONTACT_REFUSAL}): the contact is not written for it. ` +
    `${read ? '' : `Add its ${ACCOUNT} to the clone: `}${named(accounts)}.`
  );
}

/** The same, of accounts the run read and did not write: held back, or refused. */
export function notWrittenReason(accounts: ReadonlySet<string>): string {
  return (
    'its contact goes in without its account, one this run read and did not write, and the ' +
    `target refuses the relation of a contact without an account (${PRIVATE_CONTACT_REFUSAL}): ` +
    `${named(accounts)}.`
  );
}

/**
 * The same, of contacts sent before an account this run writes, in a run that
 * writes each object as it reads it and could not write the accounts first
 * (`contactRelationWriteEdges`): the update that gives each contact its
 * account comes once every object is written, after the relations. A clone
 * from records reads every object before it writes one, and gives each
 * contact its account before its relations: one of the accounts of the
 * relations and of their contacts reads them all, as many a run as it takes
 * roots, and once what this run wrote is removed, or it writes them twice.
 *
 * @param accounts - The accounts the rows name, and those of their contacts.
 */
export function afterTheRelationsReason(accounts: ReadonlySet<string>): string {
  return (
    'its contact goes in before its account, which this run gives it only once every object ' +
    'is written, after the relations, and the target refuses the relation of a contact ' +
    `without an account (${PRIVATE_CONTACT_REFUSAL}). A clone from records gives each contact ` +
    'its account before its relations: delete what this run wrote, if it ran, then clone from ' +
    'their records the accounts of the relations and of their contacts, ' +
    `${FORGE_ROOTS_MAX.toLocaleString('en-US')} at most a run: ${named(accounts)}.`
  );
}

/**
 * Why the direct relation of a contact sent before its account is left to
 * the platform: the second pass gives the contact the account, and the
 * platform writes the relation as it takes it. Counted with the rows the run
 * leaves to the platform (`RowsLeftToThePlatform`), neither sent nor failed.
 */
export const DIRECT_RELATION_LEFT: LeftToThePlatform = {
  rows: {
    field: 'IsDirect',
    value: true,
    noun: 'direct relation',
    from: "the contact's AccountId, which the second pass fills in once every object is written",
  },
};

/**
 * Why a run never gives a contact the account it went in without:
 * - `notWritten`: `AccountId` is left out of the run, or written under
 *   another name;
 * - `insertOnly`: the target lets the user the run writes as set it on a new
 *   contact only, and the account came after the contact;
 * - `notSettable`: the target lets that user set it on no contact;
 * - `refused`: a validation rule of the target refuses the update that gives
 *   it, as a simulation evaluates it (`SimulatedSecondPass`);
 * - `refusedByTheOrg`: the target refused that update, sent by the run.
 */
export type NeverGiven =
  | 'notWritten'
  | 'insertOnly'
  | 'notSettable'
  | 'refused'
  | 'refusedByTheOrg';

/** What a reason says of each, and the way to have the relation written. */
const NEVER_GIVEN: Record<NeverGiven, { why: string; toWriteIt: string }> = {
  notWritten: {
    why: "Contact's AccountId is not among the fields it writes",
    toWriteIt: "Let the run write Contact's AccountId",
  },
  insertOnly: {
    why:
      'the account is written after the contact, and the target lets the user this run writes ' +
      "as set Contact's AccountId on a new contact only",
    toWriteIt: "Let that user edit Contact's AccountId in the target",
  },
  notSettable: {
    why: "the target does not let the user this run writes as set Contact's AccountId",
    toWriteIt: "Let that user edit Contact's AccountId in the target",
  },
  refused: {
    why:
      'a validation rule of the target refuses the update that gives the contact its account, ' +
      'once both are written',
    toWriteIt: 'Turn off in the target, while the run writes, the rule the gaps name',
  },
  refusedByTheOrg: {
    why:
      'the target refused the update that gives the contact its account, once both were ' +
      'written, as the errors of the second pass say',
    toWriteIt: 'Settle in the target what that refusal names',
  },
};

/**
 * The same, of contacts the run sends without their account and never gives
 * it: no lookup at it is owed to the second pass. Taken for given, the
 * relation was left to the platform and said "to be written" of a contact
 * that never got its account. One sentence per cause: told to let the run
 * write `AccountId`, a user whose rights in the target keep it from it had
 * nothing to change in the run.
 *
 * @param accounts - The accounts of those contacts, or a contact itself where
 *   an earlier part wrote it and its account is not known.
 */
export function neverGivenReason(
  accounts: ReadonlySet<string>,
  cause: NeverGiven = 'notWritten',
): string {
  const { why, toWriteIt } = NEVER_GIVEN[cause];
  return (
    `its contact goes in without its account, and this run never gives it one: ${why}, and the ` +
    `target refuses the relation of a contact without an account (${PRIVATE_CONTACT_REFUSAL}). ` +
    `${toWriteIt} to write it: ${named(accounts)}.`
  );
}

/**
 * The same, of contacts the target held already, which the run linked the
 * rows to or wrote over: nothing the run writes gives them an account.
 */
export function heldWithoutAccountReason(contacts: ReadonlySet<string>): string {
  return (
    'its contact is one the target held already without an account, and the target refuses ' +
    `the relation of a contact without an account (${PRIVATE_CONTACT_REFUSAL}). Give the ` +
    `target's contact an account first: ${named(contacts)}.`
  );
}

/** Why a line says the relations of contacts without an account were held back. */
export const OF_A_PRIVATE_CONTACT = 'held back, their contact without an account in the target';

/** Why a line says the parents read for rows that do not go in were held back. */
export const FOR_NOBODY = 'held back, the records that need them not going in';

/** The reasons of rows held back that a line says apart from the want of their parent. */
const APART: ReadonlySet<string> = new Set([OF_A_PRIVATE_CONTACT, OF_NOBODY_THERE, FOR_NOBODY]);

/** A row held back before the write, as the step that holds them back keeps it. */
export interface HeldRelation {
  field: string;
  parentObject: string;
  reason?: string;
  /** Set on the relation of a contact without an account: said apart on the line. */
  ofAPrivateContact?: true;
  /** Set on a parent read for rows of which none goes in: said apart too (`parentsForNobody`). */
  forNobody?: true;
}

/** Whether a row was held back for a user the target has nobody for (`rowsOfNobodyThere`, a team's member). */
function namesNobodyThere({ parentObject, reason }: HeldRelation): boolean {
  return parentObject === 'User' && reason !== undefined;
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

/**
 * What the journal of a run keeps of the lookups its rows went in without
 * (`ForgeRunStore`): each owed, page by page, and whether a part filled it in.
 */
export interface OwedInTheJournal {
  owedPages(size: number): Iterable<
    ReadonlyArray<{
      update: {
        objectApiName: string;
        newId: string;
        sourceId?: string;
        fieldName: string;
        sourceRefId: string;
      };
      toRowWrittenBefore: boolean;
    }>
  >;
  wasPatched(recordId: string, fieldName: string): boolean;
}

/**
 * What the journal says of the contacts earlier parts of a run sent without
 * their account (`PrivateContacts.sentByAnEarlierPart`): those it kept, and
 * whether its bound left some out, which the target is asked about.
 */
interface EarlierParts {
  readonly sent: ReadonlyMap<string, SentWithout>;
  readonly bounded: boolean;
}

/**
 * A contact sent without the account its row named: the account, and whether
 * the lookup at it is owed to the second pass, which gives it the account
 * once the account is written (`CleanedRecord.nullifiedFks`).
 */
interface SentWithout {
  readonly contact: string;
  readonly account: string;
  readonly owed: boolean;
  /** Set when only an insert sets the lookup in the target: none is owed, see `NeverGiven`. */
  readonly insertOnly?: true;
}

/** A field of the target's describe, as much as a value of it is compared by. */
export interface ComparedField {
  name: string;
  caseSensitive?: boolean;
}

/** A value a simulation asks the target by: the field, the value, and how it compares. */
interface AskedBy {
  field: string;
  value: string;
  caseSensitive?: boolean;
}

/** What a simulation's page of contacts tells of their rows besides what it sends. */
export interface SimulatedContacts {
  /** The payloads it links by a unique value the target holds, and the field (`uniqueValueGaps`). */
  linkedByTheirValue: ReadonlyMap<Record<string, unknown>, string>;
  /** The key the writer would upsert the page by (`UpsertOfThePage.writerKey`); none, it inserts. */
  upsertKey?: string;
  /** The target's describe of Contact: how each field compares its values. */
  fields: readonly ComparedField[];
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

/** How a row read matches what was asked: an Id by its first 15 characters, a value as the target compares it. */
function matchOf(asked: Pick<AskedBy, 'field' | 'caseSensitive'>, value: string): string {
  return asked.field === 'Id' ? idKey(value) : uniqueValueKey(asked, value);
}

/** What the target answered of a contact asked: its record, and whether it holds an account. */
interface TargetContact {
  id: string;
  withAccount: boolean;
}

/** One for every relation of a contact without an account, held back. */
export class PrivateContacts {
  /** By the contact's source id, it and the account its row named, which it was sent without. */
  private readonly sentWithout = new Map<string, SentWithout>();
  /** By the contact's source id, the account of one left out of the write: see `leaveOut`. */
  private readonly notSent = new Map<string, string>();
  /** What tells them. */
  readonly leftOut = new ContactsLeftOut();
  /**
   * Of a simulation, by the contact's source id, the account it went in with,
   * its row naming it: the platform writes its direct relation as it takes
   * the contact, which a run finds in the target itself.
   */
  private readonly sentWith = new Map<string, string>();
  /** Of a simulation, by the contact's source id, the unique value it linked the contact by. */
  private readonly linkedBy = new Map<string, AskedBy>();
  /** Of a simulation, by the contact's source id, the key and value the writer would upsert it by. */
  private readonly upsertedBy = new Map<string, AskedBy>();
  /**
   * By the target's id, the copies the run created without their account:
   * read when a relation names a contact the run linked, built once after
   * the contacts are noted.
   */
  private copies: Map<string, SentWithout> | undefined;
  /**
   * Of a run taken up, by the contact's source id, those an earlier part sent
   * without the account its row named and none gave it since, and whether
   * the bound cut the read short: read from the journal when a relation first
   * names such a contact, and kept once the read went through.
   */
  private earlier: EarlierParts | undefined;
  /**
   * The direct relations of contacts given their account after the relations,
   * which the platform writes with the contact: left out of the write by
   * `withoutWhatThePlatformWrites`, and how many.
   */
  private readonly toThePlatform = new WeakSet<object>();
  private leftToThePlatform = false;
  /** By the target's id, the contacts whose account the target refused the run's update of. */
  private readonly refusedTheirAccount = new Set<string>();
  private leftCount = 0;
  /** Whether the second pass gave the contacts the accounts it owed them: `onceTheirAccountIsGiven`. */
  private accountsGiven = false;
  /** Of a simulation, by the contact's source id, the target's record it was answered. */
  private readonly inTheTarget = new Map<string, TargetContact>();
  /** Whether a read of the target's contacts was refused, and said. */
  private notChecked = false;
  /** Of a simulation, by the account's source id, what the target is asked its record by. */
  private readonly accountsBy = new Map<string, AskedBy>();
  /** Of a simulation, by the account's source id, the target's id of it; undefined, it holds none. */
  private readonly accountsHeld = new Map<string, string | undefined>();
  /** Whether a read of the target's accounts was refused, and said. */
  private accountsNotRead = false;
  /** The accounts outside the clone, and the target's contacts without one, held for so far. */
  private readonly toAdd = new Set<string>();
  private readonly ofTheTarget = new Set<string>();
  /** Whether the run writes relations: nothing is kept otherwise. */
  private readonly relationsWritten: boolean;

  /**
   * @param graph - The graph the run writes.
   * @param target - What reads the target, and the target's org.
   * @param remembered - The most contacts it remembers of each kind, those
   *   its read of the journal keeps among them: `REMEMBERED`, but for a test
   *   of the bound.
   */
  constructor(
    graph: { readonly nodes: readonly Pick<ForgeGraphNode, 'objectApiName' | 'included'>[] },
    private readonly target: {
      queryRecords(orgId: string, soql: string): Promise<Record<string, unknown>[]>;
    },
    private readonly targetOrgId: string,
    private readonly remembered = REMEMBERED,
  ) {
    this.relationsWritten = graph.nodes.some(
      (node) => node.included && node.objectApiName === ACCOUNT_CONTACT_RELATION,
    );
  }

  /**
   * Note, of the rows of `node` as the write sends them, the contacts that go
   * without the account their row named — a row that named none is private
   * in the source, which held no relation of it —, and, of a simulation, the
   * value it links each by, or the key the writer would upsert it by. Of the
   * accounts of a simulation, that value or key alone.
   *
   * @param payloads - The rows as sent, index-aligned with `cleaned`.
   */
  note(
    node: Pick<ForgeGraphNode, 'objectApiName'>,
    cleaned: ReadonlyArray<
      Pick<CleanedRecord, 'source'> & Partial<Pick<CleanedRecord, 'nullifiedFks'>>
    >,
    payloads: readonly Record<string, unknown>[],
    simulation?: SimulatedContacts,
  ): void {
    const ofAccounts = simulation !== undefined && node.objectApiName === ACCOUNT;
    if (!this.relationsWritten || (node.objectApiName !== CONTACT && !ofAccounts)) return;
    if (!ofAccounts) this.copies = undefined;
    const compared = new Map((simulation?.fields ?? []).map((field) => [field.name, field]));
    /**
     * What a contact is asked by: a unique value compared as written where the
     * describe does not say, the careful way; an External ID an upsert keys
     * by compared whatever its case where it does not say, as the describe
     * says case only of a unique field (`fieldBoundsOf`).
     */
    const by = (
      field: string | undefined,
      payload: Record<string, unknown>,
      unsaid?: boolean,
    ): AskedBy | undefined => {
      const value = field === undefined ? undefined : payload[field];
      if (field === undefined || typeof value !== 'string' || value === '') return undefined;
      const caseSensitive = compared.get(field)?.caseSensitive ?? unsaid;
      return { field, value, ...(caseSensitive !== undefined ? { caseSensitive } : {}) };
    };
    cleaned.forEach(({ source, nullifiedFks = [] }, index) => {
      const contact = source['Id'];
      if (typeof contact !== 'string') return;
      const payload = payloads[index] ?? {};
      const linked = by(simulation?.linkedByTheirValue.get(payload), payload);
      if (ofAccounts) {
        const asked = linked ?? by(simulation?.upsertKey, payload, false);
        if (asked && this.accountsBy.size < this.remembered) {
          this.accountsBy.set(idKey(contact), asked);
        }
        return;
      }
      if (linked && this.linkedBy.size < this.remembered) this.linkedBy.set(idKey(contact), linked);
      const upserted = by(simulation?.upsertKey, payload, false);
      if (upserted && this.upsertedBy.size < this.remembered) {
        this.upsertedBy.set(idKey(contact), upserted);
      }
      const account = source[ACCOUNT_OF_A_CONTACT];
      if (typeof account !== 'string' || account === '') return;
      if (hasAnAccount(payload)) {
        this.sentWithout.delete(idKey(contact));
        if (simulation && this.sentWith.size < this.remembered) {
          this.sentWith.set(idKey(contact), account);
        }
      } else if (this.sentWithout.size < this.remembered) {
        this.sentWith.delete(idKey(contact));
        const without = nullifiedFks.filter((nf) => nf.field === ACCOUNT_OF_A_CONTACT);
        const owed = without.some((nf) => nf.insertOnly !== true);
        this.sentWithout.set(idKey(contact), {
          contact,
          account,
          owed,
          ...(!owed && without.length > 0 ? { insertOnly: true as const } : {}),
        });
      }
    });
  }

  /**
   * Note a lookup the target refused the run's second pass, when it is the
   * account of a contact: given it no more, its relations are held back, as a
   * simulation that judged the update holds them, rather than sent to be
   * refused each.
   */
  refusedByTheTarget(objectApiName: string, field: string, recordId: string): void {
    if (!this.relationsWritten || objectApiName !== CONTACT || field !== ACCOUNT_OF_A_CONTACT) {
      return;
    }
    if (this.refusedTheirAccount.size < this.remembered) this.refusedTheirAccount.add(recordId);
  }

  /**
   * Note a contact copied from outside the graph (`OrphanExpander`) as those
   * of the run are: in without its account, the target refuses its relations;
   * with it, the platform writes its direct relation, which a simulation says.
   */
  noteParent(
    objectApiName: string,
    source: Readonly<Record<string, unknown>>,
    sent: Readonly<Record<string, unknown>>,
    simulated: boolean,
  ): void {
    const none = simulated ? { linkedByTheirValue: new Map(), fields: [] } : undefined;
    this.note({ objectApiName }, [{ source: { ...source } }], [{ ...sent }], none);
  }

  /**
   * Note contacts the run leaves out of the write rather than bring them along
   * for a relation the target refuses, with the account each names: their
   * relations are held back for it.
   */
  leaveOut(contacts: ReadonlyMap<string, string>): void {
    for (const [contact, account] of contacts) this.notSent.set(idKey(contact), account);
  }

  /**
   * Of `rows` about to have their missing parents copied, the relations of
   * contacts not to be, which are left out of the write: see `ContactsLeftOut`.
   */
  async withoutTheirContact<T extends Readonly<Record<string, unknown>>>(
    objectApiName: string,
    rows: readonly T[],
    run: ContactsOfARun,
    orgs: OrgsAsked,
  ): Promise<ReadonlySet<T>> {
    if (objectApiName !== ACCOUNT_CONTACT_RELATION) return new Set();
    const { relations, contacts } = await this.leftOut.relationsRefused(rows, run, orgs);
    this.leaveOut(contacts);
    return relations;
  }

  /**
   * Of `rows`, the relations whose contact the run has not written: it may
   * bring one along for them (`OrphanExpander`), and whether that contact has
   * an account is known only once it has. {@link heldOf} looks at them then.
   */
  lackingTheirContact<T extends Readonly<Record<string, unknown>>>(
    objectApiName: string,
    rows: readonly T[],
    remapper: Pick<RunWrites, 'get'>,
  ): ReadonlySet<T> {
    if (objectApiName !== ACCOUNT_CONTACT_RELATION) return new Set();
    return new Set(
      rows.filter((row) => remapper.get(String(row[CONTACT_OF_A_RELATION])) === undefined),
    );
  }

  /** {@link held} of those of `rows` that are among `relations`, by their index in `rows`. */
  async heldOf(
    relations: ReadonlySet<Record<string, unknown>>,
    rows: readonly Record<string, unknown>[],
    run: Parameters<PrivateContacts['held']>[2],
  ): Promise<Map<number, HeldRelation>> {
    if (relations.size === 0) return new Map();
    const at = [...rows.keys()].filter((index) => relations.has(rows[index]));
    const theirs = at.map((index) => rows[index]);
    const held = await this.held(ACCOUNT_CONTACT_RELATION, theirs, run);
    return new Map([...held].map(([index, why]) => [at[index], why]));
  }

  /**
   * Of the rows of `objectApiName` about to be written, by their index, the
   * relations whose contact is without an account in the target, each held
   * back with why:
   * - one the run created without an account it never wrote, or wrote and
   *   gives the contact only after the relations — of a simulation that
   *   upserts it, only when the target holds no contact under its key, or
   *   holds one without an account;
   * - one the target held, which the run linked or wrote over, and which the
   *   target says has none.
   * A simulation counts them among its gaps.
   *
   * @param rows - The rows as read.
   * @param run - What the run wrote (`remapper`) and read (`idsRead`), whether
   *   it simulates (`simulated`), whether it reads every object before it
   *   writes one (`readsEverythingFirst`), where a simulation counts what the
   *   target would refuse (`gaps`, none for a run) and what it judged the
   *   second pass to leave empty (`secondPass`), the journal of a run
   *   that keeps one (`store`), which says what its earlier parts owe, the
   *   fields it leaves out or renames (`config`), and where its notes go
   *   (`errors`).
   */
  async held(
    objectApiName: string,
    rows: readonly Record<string, unknown>[],
    run: {
      remapper: RunWrites;
      idsRead: { has(sourceId: string): boolean };
      simulated: unknown;
      readsEverythingFirst: boolean;
      gaps: { add(found: FoundGap): void } | null;
      secondPass?: { leavesEmpty(id: string, field: string): boolean } | null;
      store?: OwedInTheJournal;
      errors?: ExecutionObjectError[];
      config?: {
        readonly fieldExclusions: Readonly<Record<string, readonly string[]>>;
        readonly fieldMappings: Readonly<Record<string, Readonly<Record<string, string>>>>;
      };
    },
  ): Promise<Map<number, HeldRelation>> {
    const held = new Map<number, HeldRelation>();
    if (objectApiName !== ACCOUNT_CONTACT_RELATION) return held;
    const { remapper } = run;
    /**
     * The rows held for an account outside the clone, read and not written,
     * or written and given the contact after the relations, and theirs.
     */
    const outside = new Map<number, string>();
    const unwritten = new Map<number, string>();
    /** Those whose contact was left out of the write, by whether the run read its account. */
    const leftOut = new Map<number, string>();
    const leftOutRead = new Map<number, string>();
    const afterTheRelations = new Map<number, string>();
    const neverGiven: Record<NeverGiven, Map<number, string>> = {
      notWritten: new Map(),
      insertOnly: new Map(),
      notSettable: new Map(),
      refused: new Map(),
      refusedByTheOrg: new Map(),
    };
    /** How the update that gives a contact its account is refused, if it is: judged so, or sent and answered so. */
    const refused = ({ contact }: SentWithout): 'refused' | 'refusedByTheOrg' | undefined => {
      const copy = remapper.get(contact);
      if (copy === undefined) return undefined;
      if (this.refusedTheirAccount.has(copy)) return 'refusedByTheOrg';
      return run.secondPass?.leavesEmpty(copy, ACCOUNT_OF_A_CONTACT) ? 'refused' : undefined;
    };
    /** Whether the run writes `AccountId` under its own name, as it was asked to. */
    const writesTheAccount =
      run.config?.fieldExclusions[CONTACT]?.includes(ACCOUNT_OF_A_CONTACT) !== true &&
      run.config?.fieldMappings[CONTACT]?.[ACCOUNT_OF_A_CONTACT] === undefined;
    /** The rows whose contact the target is asked about, and the contact. */
    const asked = new Map<number, string>();
    /** Of the rows asked about, those whose contact an earlier part of the run wrote without its account. */
    const withoutIt = new Set<number>();
    /** Of the rows asked about, those whose contact the simulation counted created without one. */
    const created = new Map<number, SentWithout>();
    const ofItsAccount = (index: number, sent: SentWithout): void => {
      const { account, owed, insertOnly } = sent;
      if (remapper.get(account) === undefined) {
        if (run.idsRead.has(account)) unwritten.set(index, account);
        else outside.set(index, account);
      } else if (owed) {
        const how = refused(sent);
        (how ? neverGiven[how] : afterTheRelations).set(index, account);
      } else if (!writesTheAccount) neverGiven.notWritten.set(index, account);
      else neverGiven[insertOnly ? 'insertOnly' : 'notSettable'].set(index, account);
    };
    /**
     * Whether the contact sent without its account has it before the
     * relations: the run wrote it, and the update the second pass owes the
     * contact follows its write, in a run that reads every object before it
     * writes one. One that writes each object as it reads it gives it once
     * every object is written; one that owes none never gives it.
     */
    const givenFirst = (sent: SentWithout): boolean =>
      sent.owed &&
      (run.readsEverythingFirst || this.accountsGiven) &&
      remapper.get(sent.account) !== undefined &&
      !refused(sent);
    rows.forEach((row, index) => {
      const contact = row[CONTACT_OF_A_RELATION];
      if (typeof contact !== 'string' || contact === '') return;
      const copy = remapper.get(contact);
      if (copy === undefined) {
        const account = this.notSent.get(idKey(contact));
        if (account === undefined) return;
        (run.idsRead.has(account) ? leftOutRead : leftOut).set(index, account);
        return;
      }
      if (remapper.isCreated(contact)) {
        const sent = this.sentWithout.get(idKey(contact));
        if (sent === undefined || givenFirst(sent)) return;
        if (run.simulated && this.upsertedBy.has(idKey(contact))) {
          asked.set(index, contact);
          created.set(index, sent);
        } else {
          ofItsAccount(index, sent);
        }
        return;
      }
      if (remapper.wasCreated(contact)) {
        // Created by an earlier part of the run taken up: held as one of this
        // part's while the journal still owes it its account. Past the bound
        // of the read, one it did not keep is asked of the target; so is one
        // of a run that does not write the account, whose journal owes none.
        const earlier = run.store && this.sentByAnEarlierPart(run.store);
        const sent = earlier && earlier.sent.get(idKey(contact));
        if (sent) {
          if (!givenFirst(sent)) ofItsAccount(index, sent);
        } else if (earlier && (earlier.bounded || !writesTheAccount)) {
          asked.set(index, contact);
          if (!writesTheAccount) withoutIt.add(index);
        }
        return;
      }
      const sent = this.copyOf(copy, remapper);
      if (sent === undefined) asked.set(index, contact);
      else if (!givenFirst(sent)) ofItsAccount(index, sent);
    });
    /** The rows whose contact the target holds without an account, and that contact. */
    const withoutAccount = new Map<number, string>();
    const answered = await this.askTheTarget([...new Set(asked.values())], run);
    for (const [index, contact] of asked) {
      const found = answered.get(idKey(contact));
      const sent = created.get(index);
      if (found === undefined) {
        // Upserted by a key the target holds no contact under: created, as counted.
        if (sent !== undefined) ofItsAccount(index, sent);
      } else if (!found.withAccount) {
        if (withoutIt.has(index)) {
          // A direct relation names its contact's account. Any other names
          // another one, and nothing in hand says which is the contact's.
          const direct = rows[index]?.['IsDirect'] === true;
          neverGiven.notWritten.set(
            index,
            direct ? String(rows[index]?.[ACCOUNT_OF_A_CONTACT]) : contact,
          );
        } else {
          withoutAccount.set(index, found.id);
        }
      }
    }
    this.holdFor(held, outside, outsideTheCloneReason);
    this.holdFor(held, unwritten, notWrittenReason);
    this.holdFor(held, leftOut, contactLeftOutReason);
    this.holdFor(held, leftOutRead, (accounts) => contactLeftOutReason(accounts, true));
    // The direct relation of such a contact, to the account it is given, the
    // platform writes as the run gives it: left to it, never counted failed.
    // The others are named with the accounts they name: a clone from records
    // of the contacts' accounts alone never reads the relation of a contact
    // to another account.
    const ofTheRelations = new Set<string>();
    for (const [index, given] of [...afterTheRelations]) {
      const row = rows[index];
      const account = row?.[ACCOUNT_OF_A_CONTACT];
      if (row && typeof account === 'string' && idKey(account) === idKey(given)) {
        this.toThePlatform.add(row);
        afterTheRelations.delete(index);
        continue;
      }
      ofTheRelations.add(given);
      if (typeof account === 'string' && account !== '') ofTheRelations.add(account);
    }
    this.holdFor(held, afterTheRelations, () => afterTheRelationsReason(ofTheRelations));
    for (const cause of [
      'notWritten',
      'insertOnly',
      'notSettable',
      'refused',
      'refusedByTheOrg',
    ] as const) {
      this.holdFor(held, neverGiven[cause], (accounts) => neverGivenReason(accounts, cause));
    }
    this.holdFor(held, withoutAccount, heldWithoutAccountReason);
    for (const account of [...outside.values(), ...leftOut.values()]) {
      this.remember(this.toAdd, account);
    }
    for (const contact of withoutAccount.values()) this.remember(this.ofTheTarget, contact);
    if (held.size > 0) run.gaps?.add(this.gapOf(objectApiName, held.size));
    return held;
  }

  /**
   * `rows` without the direct relations `held` left to the platform, each
   * noted in `left` (`DIRECT_RELATION_LEFT`): the line that ends the object
   * and the run's summary count them there, neither written nor failed.
   */
  withoutWhatThePlatformWrites<T extends Record<string, unknown>>(
    rows: readonly T[],
    left: { leaveOutAs(objectApiName: string, id: string, why: LeftToThePlatform): unknown },
  ): T[] {
    return rows.filter((row) => {
      if (!this.toThePlatform.has(row)) return true;
      this.leftToThePlatform = true;
      this.leftCount++;
      left.leaveOutAs(ACCOUNT_CONTACT_RELATION, String(row['Id']), DIRECT_RELATION_LEFT);
      return false;
    });
  }

  /**
   * The relations left to the platform, read again once the second pass gave
   * their contacts the account they went in without: the platform has made
   * them by then, active and with no role, and the run links each and gives
   * it the source's fields it lacks. Left there, the clone lost the role and
   * the inactivity the source holds. None when the run left none, but for a
   * run taken up after the relations' turn, whose earlier part may have.
   *
   * One whose contact the target refused the account is held back, saying so;
   * any other the target has no relation of is sent, and refused in its words.
   */
  onceTheirAccountIsGiven<N extends Pick<ForgeGraphNode, 'objectApiName' | 'included'>>(run: {
    graph: { readonly nodes: readonly N[] };
    remapper: RunWrites;
    failedObjects: ReadonlySet<string>;
    leftToThePlatform: { linked(objectApiName: string, id: string): void };
    config: {
      dryRun: boolean;
      stream?: { everything?: boolean; resumeAfter: { has(name: string): boolean } };
    };
  }) {
    const node = run.graph.nodes.find(
      ({ included, objectApiName }) => included && objectApiName === ACCOUNT_CONTACT_RELATION,
    );
    const { stream, dryRun } = run.config;
    const takenUpAfter =
      stream?.everything === true && stream.resumeAfter.has(ACCOUNT_CONTACT_RELATION);
    if (!node || run.failedObjects.has(ACCOUNT_CONTACT_RELATION)) return undefined;
    if (!this.leftToThePlatform && !takenUpAfter) return undefined;
    this.accountsGiven = true;
    const once = `${ACCOUNT_CONTACT_RELATION} once their contact has its account`;
    return {
      node,
      pass: {
        name: ONCE_GIVEN,
        where: 'IsDirect = true',
        keep: (row: Record<string, unknown>): boolean => {
          const id = String(row['Id']);
          if (run.remapper.get(id) !== undefined) return false;
          run.leftToThePlatform.linked(ACCOUNT_CONTACT_RELATION, id);
          return true;
        },
        expected: this.leftCount,
        stopped: `Stopped ${once}`,
        end: { label: `${dryRun ? 'Simulated' : 'Completed'} ${once}`, again: true as const },
      },
    };
  }

  /** Whether the run left a direct relation to the platform: see `withoutWhatThePlatformWrites`. */
  leftAnyToThePlatform(): boolean {
    return this.leftToThePlatform;
  }

  /**
   * Of a simulation, whether `row` is the direct relation the platform writes
   * with a contact the run sends with its account, or gives it before the
   * relations: the run finds it in the target and links it, "written by the
   * platform with their contact", where the dry run said "would be inserted".
   */
  writtenWithTheirContact(
    row: Readonly<Record<string, unknown>>,
    run: { remapper: RunWrites; readsEverythingFirst: boolean },
  ): boolean {
    const contact = row[CONTACT_OF_A_RELATION];
    const account = row[ACCOUNT_OF_A_CONTACT];
    if (typeof contact !== 'string' || typeof account !== 'string') return false;
    if (!run.remapper.isCreated(contact)) return false;
    const key = idKey(contact);
    const sentWith = this.sentWith.get(key);
    if (sentWith !== undefined) return idKey(sentWith) === idKey(account);
    const sent = this.sentWithout.get(key);
    return (
      sent !== undefined &&
      idKey(sent.account) === idKey(account) &&
      sent.owed &&
      (run.readsEverythingFirst || this.accountsGiven) &&
      run.remapper.get(sent.account) !== undefined
    );
  }

  /**
   * Of a simulation, what it knows of the contact each relation of `rows`
   * names, by index: created with its account, the platform then making the
   * relation; or held by the target, under its id, where the source says the
   * relation is the contact's with its own account (`IsDirect`), or with the
   * target's id of the account it names, where the target holds that one too:
   * it may hold a relation of the two, which a run links. None for the
   * others: a relation the run inserts.
   *
   * A contact the run would upsert, or link by a value the target holds, is
   * asked of the target once, and so is an account: the relation there keeps
   * what it holds.
   */
  async simulatedContacts(
    rows: ReadonlyArray<Readonly<Record<string, unknown>>>,
    run: {
      remapper: RunWrites;
      readsEverythingFirst: boolean;
      simulated: { has(id: string): boolean } | null;
      errors?: ExecutionObjectError[];
    },
  ): Promise<Map<number, SimulatedContact>> {
    const known = new Map<number, SimulatedContact>();
    const asked = new Map<number, string>();
    /** The rows of contacts the target holds, by index, and its id of the contact. */
    const held = new Map<number, { id: string; written: boolean }>();
    rows.forEach((row, index) => {
      const contact = row[CONTACT_OF_A_RELATION];
      if (typeof contact !== 'string') return;
      const id = run.remapper.get(contact);
      if (id === undefined) return;
      const key = idKey(contact);
      if (this.linkedBy.has(key) || this.upsertedBy.has(key)) asked.set(index, contact);
      else if (this.writtenWithTheirContact(row, run)) known.set(index, 'withTheRun');
      // A run retried wrote it, or it was matched: the target's own id.
      else if (run.simulated?.has(id) !== true) held.set(index, { id, written: false });
    });
    const contacts = [...new Set(asked.values())];
    const toAsk = contacts.filter((contact) => !this.inTheTarget.has(idKey(contact)));
    const answered = await this.askTheTarget(toAsk, run);
    for (const [index, contact] of asked) {
      const key = idKey(contact);
      const found = answered.get(key) ?? this.inTheTarget.get(key);
      if (found) held.set(index, { id: found.id, written: !this.linkedBy.has(key) });
      else if (this.writtenWithTheirContact(rows[index], run)) known.set(index, 'withTheRun');
    }
    // Written by the run, a contact goes in with the account its own relation
    // names. One left as it is may have another: told by the accounts.
    const accountOf = (index: number): string | undefined => {
      const account = rows[index][ACCOUNT_OF_A_CONTACT];
      return typeof account === 'string' ? account : undefined;
    };
    const byTheirAccount = [...held].filter(
      ([index, { written }]) => !(written && this.withItsOwnAccount(rows[index], run)),
    );
    const accounts = await this.accountsInTheTarget(
      new Set(byTheirAccount.flatMap(([index]) => accountOf(index) ?? [])),
      run,
    );
    for (const [index, { id, written }] of held) {
      const own = this.withItsOwnAccount(rows[index], run);
      const account = accounts.get(idKey(accountOf(index) ?? ''));
      if (account !== undefined && !(written && own)) known.set(index, { id, account, written });
      else if (own) known.set(index, { id });
    }
    return known;
  }

  /**
   * Whether `row` is the relation of a contact the target holds with its own
   * account: the source says it is direct, and the simulation would not create
   * the account it names for a contact there before it.
   */
  private withItsOwnAccount(
    row: Readonly<Record<string, unknown>>,
    run: { remapper: RunWrites },
  ): boolean {
    const contact = row[CONTACT_OF_A_RELATION];
    const account = row[ACCOUNT_OF_A_CONTACT];
    return (
      row['IsDirect'] === true &&
      typeof contact === 'string' &&
      typeof account === 'string' &&
      (this.upsertedBy.has(idKey(contact)) || !run.remapper.isCreated(account))
    );
  }

  /** Hold back `rows`, one sentence for all, naming the Ids each row is held for. */
  private holdFor(
    held: Map<number, HeldRelation>,
    rows: ReadonlyMap<number, string>,
    reason: (ids: ReadonlySet<string>) => string,
  ): void {
    if (rows.size === 0) return;
    const said = reason(new Set(rows.values()));
    for (const index of rows.keys()) {
      held.set(index, {
        field: CONTACT_OF_A_RELATION,
        parentObject: CONTACT,
        reason: said,
        ofAPrivateContact: true,
      });
    }
  }

  /**
   * The contacts earlier parts of the run sent without the account their row
   * named, by source id, that no part gave it since: the journal's owed
   * lookups at Contact's account no mark says were filled in. Read a page at
   * a time, up to the bound, and kept once the read went through: a read
   * that fails fails the write it came for, and the next write reads again.
   * Kept as it was set before the read, the map left empty by a failed read
   * was taken for read, and the next page of relations sent one of a contact
   * without an account, which the target refused.
   */
  private sentByAnEarlierPart(store: OwedInTheJournal): EarlierParts {
    if (this.earlier !== undefined) return this.earlier;
    const sent = new Map<string, SentWithout>();
    let bounded = false;
    read: for (const page of store.owedPages(OWED_PAGE)) {
      for (const { update, toRowWrittenBefore } of page) {
        const contact = update.sourceId;
        if (
          toRowWrittenBefore ||
          contact === undefined ||
          update.objectApiName !== CONTACT ||
          update.fieldName !== ACCOUNT_OF_A_CONTACT ||
          store.wasPatched(update.newId, update.fieldName)
        ) {
          continue;
        }
        if (sent.size >= this.remembered) {
          bounded = true;
          break read;
        }
        sent.set(idKey(contact), { contact, account: update.sourceRefId, owed: true });
      }
    }
    this.earlier = { sent, bounded };
    return this.earlier;
  }

  /** Keep an Id among those counted, up to the bound. */
  private remember(kept: Set<string>, id: string): void {
    if (kept.size < this.remembered) kept.add(id);
  }

  /**
   * The copy without an account the run created whose target id is `copy`,
   * when it created one: the index is built once after the contacts are
   * noted, and only when a relation names a contact the run linked.
   */
  private copyOf(copy: string, remapper: RunWrites): SentWithout | undefined {
    if (this.copies === undefined) {
      this.copies = new Map();
      for (const sent of this.sentWithout.values()) {
        const id = remapper.get(sent.contact);
        // By the whole id: a simulation's ids differ in their last characters.
        if (id !== undefined && remapper.isCreated(sent.contact)) this.copies.set(id, sent);
      }
    }
    return this.copies.get(copy);
  }

  /**
   * Of `contacts`, what the target holds of each, by the source id: asked by
   * the target's id of a contact the run linked or wrote over; of a
   * simulation, whose ids are its own, by the unique value it linked the
   * contact by or the key it would upsert it by — one it did neither for, it
   * knows nothing of. A read the target refuses says none: the relation goes
   * as it did, for the target to answer, and a note says it was not checked,
   * which the dry run promised without a word.
   */
  private async askTheTarget(
    contacts: readonly string[],
    run: { remapper: RunWrites; simulated: unknown; errors?: ExecutionObjectError[] },
  ): Promise<Map<string, TargetContact>> {
    const asked = new Map<string, AskedBy>();
    for (const contact of contacts) {
      const key = idKey(contact);
      // The value a simulation linked the contact by first: the run refuses
      // its write naming the record that holds it, and links it there, upsert
      // or not.
      const by: AskedBy | undefined = run.simulated
        ? (this.linkedBy.get(key) ?? this.upsertedBy.get(key))
        : (() => {
            const id = run.remapper.get(contact);
            return id === undefined ? undefined : { field: 'Id', value: id };
          })();
      if (by !== undefined) asked.set(key, by);
    }
    const answered = new Map<string, TargetContact>();
    try {
      for (const [key, row] of await this.recordsBy(CONTACT, asked, ACCOUNT_OF_A_CONTACT)) {
        answered.set(key, { id: String(row['Id']), withAccount: hasAnAccount(row) });
      }
    } catch (error: unknown) {
      this.sayNotChecked(contacts.length, error, run.errors);
      return new Map();
    }
    if (run.simulated) {
      for (const [contact, found] of answered) {
        if (this.inTheTarget.size < this.remembered) this.inTheTarget.set(contact, found);
      }
    }
    return answered;
  }

  /**
   * The records of `objectApiName` the target holds by what each key of
   * `asked` is asked by, by that key, with `column` where one is named.
   *
   * @throws What the target answered a read it refused.
   */
  private async recordsBy(
    objectApiName: string,
    asked: ReadonlyMap<string, AskedBy>,
    column?: string,
  ): Promise<Map<string, Record<string, unknown>>> {
    /** Per field, what is asked by it, and the keys of each value as rows match it. */
    const byField = new Map<
      string,
      { compare: AskedBy; values: Set<string>; keysOf: Map<string, string[]> }
    >();
    for (const [key, by] of asked) {
      const held = byField.get(by.field) ?? {
        compare: by,
        values: new Set<string>(),
        keysOf: new Map<string, string[]>(),
      };
      held.values.add(by.value);
      const match = matchOf(by, by.value);
      held.keysOf.set(match, [...(held.keysOf.get(match) ?? []), key]);
      byField.set(by.field, held);
    }
    const records = new Map<string, Record<string, unknown>>();
    for (const [field, { compare, values, keysOf }] of byField) {
      const name = assertSoqlIdentifier(field);
      const selected = [...new Set(['Id', name, ...(column !== undefined ? [column] : [])])];
      for (const list of idLists([...values], IDS_PER_READ)) {
        const read = await this.target.queryRecords(
          this.targetOrgId,
          `SELECT ${selected.join(', ')} FROM ${objectApiName} WHERE ${name} IN (${list})`,
        );
        for (const row of read) {
          const value = row[field];
          if (typeof value !== 'string') continue;
          for (const key of keysOf.get(matchOf(compare, value)) ?? []) records.set(key, row);
        }
      }
    }
    return records;
  }

  /**
   * Of a simulation, the target's record of each of `accounts`, by the source
   * id: the target's own id of one the run read there, and what it holds by
   * the value or the key the simulation linked it by or the writer would
   * upsert it by. None of one the run would create. A read the target refuses
   * says none, which is noted: a relation it holds then counts as inserted.
   */
  private async accountsInTheTarget(
    accounts: ReadonlySet<string>,
    run: {
      remapper: RunWrites;
      simulated: { has(id: string): boolean } | null;
      errors?: ExecutionObjectError[];
    },
  ): Promise<Map<string, string>> {
    const known = new Map<string, string>();
    const toAsk = new Map<string, AskedBy>();
    for (const account of accounts) {
      const key = idKey(account);
      const by = this.accountsBy.get(key);
      if (by && !this.accountsHeld.has(key)) {
        toAsk.set(key, by);
        continue;
      }
      const id = by ? this.accountsHeld.get(key) : run.remapper.get(account);
      if (id !== undefined && run.simulated?.has(id) !== true) known.set(key, id);
    }
    if (toAsk.size === 0) return known;
    try {
      const read = await this.recordsBy(ACCOUNT, toAsk);
      for (const key of toAsk.keys()) {
        const row = read.get(key);
        const id = row === undefined ? undefined : String(row['Id']);
        if (id !== undefined) known.set(key, id);
        if (this.accountsHeld.size < this.remembered) this.accountsHeld.set(key, id);
      }
    } catch (error: unknown) {
      if (run.errors && !this.accountsNotRead) {
        run.errors.push({
          objectApiName: ACCOUNT_CONTACT_RELATION,
          stage: 'scope',
          failedCount: 0,
          attemptedCount: 0,
          samples: [
            {
              recordSummary: 'Not checked: which of them the target holds already',
              messages: [
                `The target did not let ${toAsk.size} account(s) be read ` +
                  `(${extractErrorMessage(error)}): a relation it holds of one of them is counted ` +
                  'among those to insert, and the run links to it.',
              ],
            },
          ],
        });
      }
      this.accountsNotRead = true;
    }
    return known;
  }

  /** Note, once a run, that the target would not say whether the contacts of relations have an account. */
  private sayNotChecked(
    contacts: number,
    error: unknown,
    errors: ExecutionObjectError[] | undefined,
  ): void {
    if (errors === undefined || this.notChecked) return;
    this.notChecked = true;
    errors.push({
      objectApiName: ACCOUNT_CONTACT_RELATION,
      stage: 'scope',
      failedCount: 0,
      attemptedCount: 0,
      samples: [
        {
          recordSummary: 'Not checked: whether their contacts have an account in the target',
          messages: [
            `The target did not let ${contacts} contact(s) it holds be read ` +
              `(${extractErrorMessage(error)}), and it refuses the relation of a contact ` +
              'without an account: those of such a contact fail as they are written.',
          ],
        },
      ],
    });
  }

  /**
   * The gap of the relations held back, as a simulation counts it: how many
   * accounts outside the clone their contacts name, which adding to the clone
   * writes them, and how many contacts of the target hold none — over the
   * whole run, as `SimulationGaps` keeps the largest of each.
   */
  private gapOf(objectApiName: string, rows: number): FoundGap {
    const detail = {
      ...(this.toAdd.size > 0 ? { accountsToAdd: this.toAdd.size } : {}),
      ...(this.ofTheTarget.size > 0 ? { targetContactsWithoutAccount: this.ofTheTarget.size } : {}),
    };
    return {
      kind: 'private_contact',
      severity: 'blocking',
      objectApiName,
      field: CONTACT_OF_A_RELATION,
      rows,
      ...(Object.keys(detail).length > 0 ? { detail } : {}),
      decisions: ['exclude_object', 'ignore'],
    };
  }
}

/**
 * The rows held back for want of their parent, as a line says them: those of
 * contacts without an account apart, those naming a user the target has nobody
 * for, and the parents read for rows that do not go in, each reason with how
 * many it holds back. None when there are none.
 *
 * @param wantOfTheirParent - How a line says the others.
 */
export function heldByTheirWhy(
  held: Iterable<HeldRelation>,
  wantOfTheirParent: string,
): Array<{ count: number; why: string }> {
  let parents = 0;
  let privateContacts = 0;
  let nobody = 0;
  let forNobody = 0;
  for (const entry of held) {
    if (entry.ofAPrivateContact === true) privateContacts++;
    else if (entry.forNobody === true) forNobody++;
    else if (namesNobodyThere(entry)) nobody++;
    else parents++;
  }
  return [
    ...(parents > 0 ? [{ count: parents, why: wantOfTheirParent }] : []),
    ...(privateContacts > 0 ? [{ count: privateContacts, why: OF_A_PRIVATE_CONTACT }] : []),
    ...(nobody > 0 ? [{ count: nobody, why: OF_NOBODY_THERE }] : []),
    ...(forNobody > 0 ? [{ count: forNobody, why: FOR_NOBODY }] : []),
  ];
}

/**
 * Why every row of an object was held back before its write, as the line that
 * ends it says it: for want of their parent, as a relation of a contact
 * without an account, for a user the target has nobody for, as read for rows
 * that do not go in, or several.
 */
export function everyRecordHeldBack(held: Iterable<HeldRelation>): string {
  return everyRecordOfThePagesHeldBack(heldByTheirWhy(held, '').map(({ why }) => why));
}

/**
 * The same, of an object read page by page, from the reasons its pages held
 * rows back for, as the line counts them (`heldByTheirWhy`). Said of every
 * reason as wanting a parent, a clone of whole tables whose relations were
 * all held back for their contacts said "every record points at a parent
 * this run did not write".
 */
export function everyRecordOfThePagesHeldBack(reasons: Iterable<string>): string {
  const met = new Set(reasons);
  const whys = [
    ...(met.size === 0 || [...met].some((why) => !APART.has(why))
      ? ['points at a parent this run did not write']
      : []),
    ...(met.has(OF_A_PRIVATE_CONTACT)
      ? ['is a relation of a contact without an account in the target, which refuses it']
      : []),
    ...(met.has(OF_NOBODY_THERE) ? [`is ${OF_NOBODY_THERE}`] : []),
    ...(met.has(FOR_NOBODY) ? ['was read for records that do not go in'] : []),
  ];
  return `every record ${whys.join(', or ')}.`;
}

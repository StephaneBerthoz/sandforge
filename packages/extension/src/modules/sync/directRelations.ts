/**
 * The relation the platform makes with a contact and its account.
 *
 * In an org with Contacts to Multiple Accounts, a contact taken with its
 * account gets the direct relation of the two (`AccountContactRelation`) from
 * the platform, active and with no role. The relation the source holds of
 * them is that one: sent beside it, on a real org, it was refused — "This
 * contact already has a relationship with this account" — for a relation the
 * refusal does not name, so every Sync of accounts, contacts and relations
 * ended partial, and a role on a contact's own account was not copied.
 *
 * So before it writes relations, a run reads the direct ones the target
 * holds of their contacts, takes each for the source's of the same contact
 * and account, and gives it by an update the source's fields it lacks. That
 * of a contact the run created is the platform's, made a moment before. That
 * of a contact the target held already may hold what someone put there: it is
 * given only the fields it holds empty, and keeps the others, which is said.
 *
 * No relation taken so was created by the run: removing the run deletes none
 * but with the contact it goes with, and gives back what the update wrote.
 */

import {
  syncMatchKeyOf,
  type SyncObjectConfig,
  type SyncObjectResult,
  type SyncObjectSimulation,
  type SyncWriteCheck,
} from '@sandforge/shared';
import { assertSoqlIdentifier, sanitizeSoqlValue } from '../../core/common/soqlValidator.js';
import {
  ACCOUNT,
  ACCOUNT_CONTACT_RELATION,
  CONTACT,
  CONTACT_FIELD,
} from '../../core/common/platformRecords.js';
import type { ContactPointNeutralizer } from '../forge/stages/ContactPointNeutralizer.js';
import type { OperationOutcome } from './DataSync.js';
import { neutralizeSyncRows } from './syncContactPoints.js';
import type { SyncRunLinks, WrittenContact } from './syncRowPreparation.js';
import { createOnlyFieldsOf, type TargetWriteFields } from './targetWriteFields.js';
import { personContactsCheckLines, personContactsLines } from './personContacts.js';
import { WriteCancelledError } from './WriteCancelledError.js';

/** The lookup of a contact, and of a relation, at its account. */
export const ACCOUNT_FIELD = 'AccountId';

/** The contacts one read of their direct relations names. */
export const RELATION_READS_PER_STATEMENT = 200;

/** A contact as a write sent it: the account it went in with, and whether it was created. */
export function writtenContactOf(
  payload: Readonly<Record<string, unknown>>,
  created: boolean,
): WrittenContact {
  const account = payload[ACCOUNT_FIELD];
  return { ...(typeof account === 'string' && account !== '' ? { account } : {}), created };
}

/** What a relation is told by, or the platform sets itself: never given by an update. */
const NOT_GIVEN: ReadonlySet<string> = new Set([
  'Id',
  'IsDirect',
  ACCOUNT_FIELD,
  CONTACT_FIELD,
  'attributes',
]);

/** A relation as the write would send it, its lookups at the target's records. */
export interface RelationRow {
  /** Its place among the records handed to the write. */
  at: number;
  payload: Readonly<Record<string, unknown>>;
}

/** The direct relation a row stands for. */
export interface DirectRelation {
  /**
   * Its id in the target; absent in a simulation, of a contact the run would
   * write: created, it has none yet, and matched by a key, the simulation
   * knows its record is there and not which one it is.
   */
  id?: string;
  /** What it holds of the fields the row carries; absent as `id` is. */
  held?: Readonly<Record<string, unknown>>;
  /** Whether the run created its contact, the relation being the platform's of a moment before. */
  ofItsContact: boolean;
}

/** What an update gives the relations taken for the source's, and what they keep. */
export interface RelationsGiven {
  /** One entry a relation that lacks something, with its `Id` when it has one. */
  updates: Array<Record<string, unknown>>;
  /** The relations that keep a value the source holds another of, and those fields. */
  kept: { records: number; fields: string[] };
}

/** What taking the platform's relations for the source's came to. */
export type DirectRelationsSaid = NonNullable<SyncObjectResult['directRelations']>;

/** Whether the write of `config` may send a relation the platform has made. */
export function mayMeetDirectRelations(
  config: Pick<SyncObjectConfig, 'objectApiName' | 'operation'>,
): boolean {
  return (
    config.objectApiName === ACCOUNT_CONTACT_RELATION &&
    (config.operation === 'insert' || config.operation === 'upsert')
  );
}

/** An id by its first fifteen characters: the case-sensitive id both forms share. */
const idKey = (id: unknown): string => String(id).slice(0, 15);
const isFilled = (value: unknown): boolean => value !== null && value !== undefined && value !== '';
const pairOf = (row: Readonly<Record<string, unknown>>): string | undefined =>
  isFilled(row[ACCOUNT_FIELD]) && isFilled(row[CONTACT_FIELD])
    ? `${idKey(row[ACCOUNT_FIELD])}|${idKey(row[CONTACT_FIELD])}`
    : undefined;
const RECORD_ID = /^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/;

/** Whether a relation holds the value a row carries, an id by either of its lengths. */
function holds(held: unknown, value: unknown): boolean {
  if (!isFilled(held) || !isFilled(value)) return isFilled(held) === isFilled(value);
  const [a, b] = [String(held), String(value)];
  if (RECORD_ID.test(a) && RECORD_ID.test(b)) return idKey(a) === idKey(b);
  return a === b;
}

/**
 * The fields of the rows an update may give a relation: those the target
 * takes on an update, without what tells the relation.
 */
export function givenFieldsOf(
  rows: readonly RelationRow[],
  target: Pick<TargetWriteFields, 'creatable' | 'updatable'> | null,
): string[] {
  const createOnly = target ? createOnlyFieldsOf(target) : new Set<string>();
  return [...new Set(rows.flatMap(({ payload }) => Object.keys(payload)))]
    .filter((field) => !NOT_GIVEN.has(field) && !createOnly.has(field))
    .sort();
}

/**
 * Of the rows a write would send, those the target holds the direct relation
 * of, by their place. An upsert's row whose relation holds the row's key is
 * left out: the upsert finds that relation itself.
 *
 * @param input.fields - The fields to read of each relation (`givenFieldsOf`).
 * @param input.simulated - Whether nothing is written: the relation of a
 *   contact the run would write is told from the account it would go in with.
 * @throws What the target answered a read it refused.
 */
export async function directRelationsOf(input: {
  config: Pick<SyncObjectConfig, 'operation' | 'externalIdField' | 'matchKey'>;
  rows: readonly RelationRow[];
  fields: readonly string[];
  links: Pick<SyncRunLinks, 'contactWritten'>;
  query?: (soql: string) => Promise<ReadonlyArray<Record<string, unknown>>>;
  simulated?: boolean;
}): Promise<Map<number, DirectRelation>> {
  const { config, rows, fields, links, query, simulated = false } = input;
  const found = new Map<number, DirectRelation>();
  const toRead = new Set<string>();
  for (const { at, payload } of rows) {
    if (pairOf(payload) === undefined) continue;
    const contact = String(payload[CONTACT_FIELD]);
    const written = simulated ? links.contactWritten(contact) : undefined;
    if (!written || (!written.created && written.account === undefined)) {
      toRead.add(contact);
    } else if (
      written.account !== undefined &&
      idKey(written.account) === idKey(payload[ACCOUNT_FIELD])
    ) {
      found.set(at, { ofItsContact: written.created });
    }
  }
  if (toRead.size === 0 || !query) return found;
  const keys =
    config.operation === 'upsert'
      ? (syncMatchKeyOf(config) ?? [config.externalIdField ?? 'Id'])
      : [];
  const columns = [...new Set(['Id', ACCOUNT_FIELD, CONTACT_FIELD, ...fields, ...keys])].map(
    (field) => assertSoqlIdentifier(field),
  );
  const byPair = new Map<string, Record<string, unknown>>();
  const contacts = [...toRead];
  for (let from = 0; from < contacts.length; from += RELATION_READS_PER_STATEMENT) {
    const named = contacts
      .slice(from, from + RELATION_READS_PER_STATEMENT)
      .map((id) => `'${sanitizeSoqlValue(id)}'`)
      .join(', ');
    const relations = await query(
      `SELECT ${columns.join(', ')} FROM ${ACCOUNT_CONTACT_RELATION} ` +
        `WHERE IsDirect = true AND ${CONTACT_FIELD} IN (${named})`,
    );
    for (const relation of relations) {
      const pair = pairOf(relation);
      if (pair !== undefined && typeof relation['Id'] === 'string') byPair.set(pair, relation);
    }
  }
  for (const { at, payload } of rows) {
    const pair = pairOf(payload);
    const held = pair === undefined || found.has(at) ? undefined : byPair.get(pair);
    if (!held) continue;
    const byItsKey =
      keys.length > 0 && keys.every((key) => isFilled(held[key]) && holds(held[key], payload[key]));
    if (byItsKey) continue;
    found.set(at, {
      id: String(held['Id']),
      held,
      ofItsContact: links.contactWritten(String(payload[CONTACT_FIELD]))?.created === true,
    });
  }
  return found;
}

/**
 * What to give each relation taken for a row's: the fields it holds another
 * value of, when its contact came with the run; those it holds empty, when
 * the target held the contact before. Two rows that stand for one relation —
 * two accounts of the source the target takes for one — give it the first's.
 */
export function relationsGiven(
  rows: readonly RelationRow[],
  found: ReadonlyMap<number, DirectRelation>,
  fields: readonly string[],
): RelationsGiven {
  const updates: Array<Record<string, unknown>> = [];
  const keptFields = new Set<string>();
  let kept = 0;
  const taken = new Set<string>();
  for (const { at, payload } of rows) {
    const relation = found.get(at);
    if (!relation) continue;
    if (relation.id !== undefined) {
      if (taken.has(relation.id)) continue;
      taken.add(relation.id);
    }
    const given: Record<string, unknown> = {};
    let keeps = false;
    for (const field of fields) {
      if (!Object.prototype.hasOwnProperty.call(payload, field)) continue;
      const value = payload[field];
      if (value === undefined) continue;
      if (relation.held === undefined) {
        if (isFilled(value) && !(field === 'IsActive' && value === true)) given[field] = value;
        continue;
      }
      if (holds(relation.held[field], value)) continue;
      if (relation.ofItsContact || !isFilled(relation.held[field])) given[field] = value;
      else if (isFilled(value)) {
        keeps = true;
        keptFields.add(field);
      }
    }
    if (keeps) kept++;
    if (Object.keys(given).length > 0) {
      updates.push({ ...(relation.id !== undefined ? { Id: relation.id } : {}), ...given });
    }
  }
  return { updates, kept: { records: kept, fields: [...keptFields].sort() } };
}

/** Whether a contact is still at the account: the field sent of a direct relation the target may not take. */
const IS_ACTIVE = 'IsActive';

/**
 * The fields to send an update again without, once the target refused it:
 * those its answer names, and where it names none the record carries,
 * `IsActive` — no real org was seen to make the direct relation of a contact
 * inactive, and a role beside it was lost with it. None when nothing would be
 * left to send.
 */
function refusedOf(
  record: Readonly<Record<string, unknown>>,
  answer: Pick<OperationOutcome, 'errorDetails'>,
): string[] {
  const sent = Object.keys(record).filter((field) => field !== 'Id');
  const named = new Set(
    (answer.errorDetails ?? []).flatMap(({ fields }) => fields.map((field) => field.toLowerCase())),
  );
  const refused = sent.filter((field) => named.has(field.toLowerCase()));
  const out = refused.length > 0 ? refused : sent.filter((field) => field === IS_ACTIVE);
  return out.length < sent.length ? out : [];
}

/**
 * Give the relations the target holds the source's fields they lack, and say
 * what it came to. The emails and phone numbers among them are made
 * unreachable first, as those of the rows the write sends are.
 *
 * An update the target refuses goes again without the fields it refused
 * ({@link refusedOf}), so that one field does not keep the others out, and
 * the fields it went without are named with the target's words. One that
 * nothing is left of leaves the relation as it is, taken for the source's all
 * the same, with the target's words too.
 */
export async function giveDirectRelations(input: {
  rows: readonly RelationRow[];
  found: ReadonlyMap<number, DirectRelation>;
  fields: readonly string[];
  target: Pick<TargetWriteFields, 'fields'> | null;
  contactPoints?: ContactPointNeutralizer;
  update: (records: Record<string, unknown>[]) => Promise<OperationOutcome[]>;
}): Promise<DirectRelationsSaid> {
  const { found, fields, target, contactPoints, update } = input;
  const rows = input.rows.flatMap(({ at, payload }) =>
    found.has(at) ? [{ at, payload: { ...payload } }] : [],
  );
  if (contactPoints && target?.fields) {
    neutralizeSyncRows(
      contactPoints,
      ACCOUNT_CONTACT_RELATION,
      target.fields,
      rows.map(({ payload }) => payload),
    );
  }
  const { updates, kept } = relationsGiven(rows, found, fields);
  /** The row each relation is given the fields of, whose emails and phones it counts once taken. */
  const rowOf = new Map<string | undefined, Record<string, unknown>>(
    // Of two rows that name one relation, the first gives it its fields.
    [...rows].reverse().map(({ at, payload }) => [found.get(at)?.id, payload]),
  );
  let given = 0;
  let refusal: string | undefined;
  const without = { records: 0, fields: new Set<string>(), refusal: '' };
  type Sent = { record: Record<string, unknown>; out: string[]; words?: string };
  /** What the answers leave to send again, each without what it was refused on. */
  const settle = (sent: readonly Sent[], answers: readonly OperationOutcome[]): Sent[] =>
    sent.flatMap(({ record, out, words }, at): Sent[] => {
      const answer = answers[at];
      if (!answer) return [];
      if (answer.success) {
        given++;
        const id = record['Id'];
        const row = typeof id === 'string' ? rowOf.get(id) : undefined;
        if (row) contactPoints?.wrote(ACCOUNT_CONTACT_RELATION, row, { sent: record });
        if (words !== undefined) {
          without.records++;
          without.refusal ||= words;
          for (const field of out) without.fields.add(field);
        }
        return [];
      }
      const said = words ?? `${String(record['Id'])}: ${answer.errors[0] ?? 'not updated'}`;
      const refused = refusedOf(record, answer);
      if (refused.length === 0) {
        refusal ??= said;
        return [];
      }
      const left = Object.entries(record).filter(([field]) => !refused.includes(field));
      return [{ record: Object.fromEntries(left), out: [...out, ...refused], words: said }];
    });
  let toSend = updates.map((record): Sent => ({ record, out: [] }));
  while (toSend.length > 0) {
    const sent = toSend;
    try {
      toSend = settle(sent, await update(sent.map(({ record }) => record)));
    } catch (err: unknown) {
      // A cancel, or a call that failed: what was answered before it stands.
      if (err instanceof WriteCancelledError) settle(sent, err.written);
      refusal ??= err instanceof Error ? err.message : String(err);
      break;
    }
  }
  return {
    records: found.size,
    given,
    ...(refusal !== undefined ? { refusal } : {}),
    ...(without.records > 0 ? { without: { ...without, fields: [...without.fields].sort() } } : {}),
    ...(kept.records > 0 ? { kept } : {}),
  };
}

/**
 * Whether the target kept out something of the source's the run was to give
 * the relations linked, all of it or a field: a role the target lacks is not
 * a run that copied everything. A value a relation keeps as its own is not
 * one: the run leaves it by rule.
 */
export function directRelationsFell(said: SyncObjectResult['directRelations']): boolean {
  return said?.refusal !== undefined || said?.without !== undefined;
}

/** `rows` without those taken for a relation of the target, of whatever a run hands its write. */
export function withoutTaken<
  P extends {
    records: unknown[];
    sourceIds: unknown[];
    sources: unknown[];
    unsettled: unknown[];
  },
>(prepared: P, taken: { has(at: number): boolean }): P {
  const sent = (_: unknown, at: number): boolean => !taken.has(at);
  return {
    ...prepared,
    records: prepared.records.filter(sent),
    sourceIds: prepared.sourceIds.filter(sent),
    sources: prepared.sources.filter(sent),
    // A value a row, or none where nothing was compared with the target.
    unsettled:
      prepared.unsettled.length === prepared.records.length
        ? prepared.unsettled.filter(sent)
        : prepared.unsettled,
  };
}

/** An object's result, with the relations taken for the source's counted and said. */
export function withDirectRelations(
  result: SyncObjectResult,
  said: DirectRelationsSaid | { unread: string } | undefined,
): SyncObjectResult {
  if (!said) return result;
  if ('unread' in said) {
    return {
      ...result,
      errors: [
        ...result.errors,
        'The relations the target holds of these contacts with their own accounts were not ' +
          "looked up, so the source's were written as read, and the target refuses a second " +
          `one: ${said.unread}`,
      ],
    };
  }
  if (said.records === 0) return result;
  return { ...result, skipped: result.skipped + said.records, directRelations: said };
}

/** The lines the command prints of the relations a run took for the source's. */
export function directRelationsLines(said: SyncObjectResult['directRelations']): string[] {
  if (!said) return [];
  const { records, given, refusal, without, kept } = said;
  return [
    `${records} record(s) linked to the relation the platform makes of their contact with its ` +
      `account, not written; ${given} given the source's fields ${given === 1 ? 'it' : 'they'} ` +
      `lacked${refusal !== undefined ? `, the others left as they are (${refusal})` : ''}.`,
    ...(without
      ? [
          `${without.records} of them given without ${without.fields.join(', ')}, which the ` +
            `target refused (${without.refusal}).`,
        ]
      : []),
    ...(kept ? [`${kept.records} of them ${keepsWords(kept.records, kept.fields)}.`] : []),
  ];
}

/**
 * The lines the command prints of the records a run linked to those the
 * platform makes itself: the contact role it wrote with an opportunity, the
 * relations it made of the contacts with their accounts, and the contacts it
 * wrote with person accounts.
 */
export function linkedToThePlatformLines(
  result: Pick<SyncObjectResult, 'writtenByThePlatform' | 'directRelations' | 'personContacts'> &
    Partial<Pick<SyncObjectResult, 'operation'>>,
): string[] {
  const roles = result.writtenByThePlatform;
  return [
    ...(roles
      ? [
          `${roles.records} record(s) linked to the contact role the platform wrote with their ` +
            `opportunity, for its contact, not written; ${roles.given} given the source's ` +
            `fields ${roles.given === 1 ? 'it' : 'they'} lacked` +
            (roles.refusal
              ? `, the others left as the platform wrote them (${roles.refusal}).`
              : '.'),
        ]
      : []),
    ...directRelationsLines(result.directRelations),
    ...personContactsLines(result),
  ];
}

/** Of an object's records counted skipped, those the run linked rather than wrote. */
export function linkedOfTheResult(
  result: Partial<
    Pick<
      SyncObjectResult,
      | 'writtenByThePlatform'
      | 'directRelations'
      | 'personContacts'
      | 'linkedToExisting'
      | 'linkedToCreated'
    >
  >,
): number {
  return [
    result.writtenByThePlatform,
    result.directRelations,
    result.personContacts,
    result.linkedToExisting,
    result.linkedToCreated,
  ].reduce((sum, linked) => sum + (linked?.records ?? 0), 0);
}

/** The lines the command prints of them under what a run's gate counted. */
export function directRelationsCheckLines(
  check: Pick<
    SyncWriteCheck,
    'relationsLinked' | 'relationsByThePlatform' | 'personContactsLinked' | 'personAccountsUpdated'
  >,
): string[] {
  const { relationsLinked = 0, relationsByThePlatform = 0 } = check;
  return [
    ...(relationsLinked > 0
      ? [
          `  not counted: ${relationsLinked} ${ACCOUNT_CONTACT_RELATION} record(s) the platform ` +
            'makes itself with the contacts the run creates, for their account: the run links ' +
            'each and does not send it',
        ]
      : []),
    ...(relationsByThePlatform > 0
      ? [
          `  of them, up to ${relationsByThePlatform} ${ACCOUNT_CONTACT_RELATION} record(s) the ` +
            'platform makes itself with the contacts the run writes, for their account: the run ' +
            'links each and does not send it',
        ]
      : []),
    ...personContactsCheckLines(check),
  ];
}

const keepsWords = (records: number, fields: readonly string[]): string =>
  `${records === 1 ? 'keeps its' : 'keep their'} own value of ${fields.join(', ')}, which the ` +
  'source holds another of: the target held the contact before the run';

/** What a simulation says of the relations a run would take for the source's. */
export function directRelationsNotes(
  rows: readonly RelationRow[],
  found: ReadonlyMap<number, DirectRelation>,
  fields: readonly string[],
): string[] {
  const notes: string[] = [];
  const namesOf = ({ updates }: RelationsGiven): string[] =>
    [...new Set(updates.flatMap((record) => Object.keys(record)))]
      .filter((field) => field !== 'Id')
      .sort();
  const only = (which: (relation: DirectRelation) => boolean): Map<number, DirectRelation> =>
    new Map([...found].filter(([, relation]) => which(relation)));
  const made = only((relation) => relation.ofItsContact);
  if (made.size > 0) {
    const names = namesOf(relationsGiven(rows, made, fields));
    notes.push(
      `${made.size} record(s) would be linked to the relation the platform makes with their ` +
        'contact, for its account, not inserted' +
        (names.length > 0
          ? `: an update gives it the source's fields it lacks (${names.join(', ')}).`
          : '.'),
    );
  }
  const matched = only((relation) => !relation.ofItsContact && relation.held === undefined);
  if (matched.size > 0) {
    notes.push(
      `${matched.size} record(s) would be linked to the relation the target holds of their ` +
        'contact with its account, not inserted: an update gives it the fields it holds empty, ' +
        'and it keeps its own value of the others.',
    );
  }
  const earlier = only((relation) => !relation.ofItsContact && relation.held !== undefined);
  if (earlier.size > 0) {
    const given = relationsGiven(rows, earlier, fields);
    const names = namesOf(given);
    const said = [
      ...(names.length > 0
        ? [`an update gives it the fields it holds empty (${names.join(', ')})`]
        : []),
      ...(given.kept.records > 0
        ? [
            `it keeps its own value of ${given.kept.fields.join(', ')}, which the source holds ` +
              'another of',
          ]
        : []),
    ];
    notes.push(
      `${earlier.size} record(s) would be linked to the relation the target holds of their ` +
        `contact with its account, not inserted${said.length > 0 ? `: ${said.join(', and ')}` : ''}.`,
    );
  }
  return notes;
}

/** What a simulation says when the target would not list the relations it holds. */
export function directRelationsUnreadNote(why: string): string {
  return (
    'The relations the target holds of the contacts this run does not write could not be read: ' +
    `one of the source's with a contact's own account would be refused as a second one. ${why}`
  );
}

/** What a simulation counts of them, beside its other counts. */
export function simulatedDirectRelations(
  linked: number,
): Pick<SyncObjectSimulation, 'directRelations'> {
  return linked > 0 ? { directRelations: linked } : {};
}

/**
 * Of the relations a run's gate counts to write, those the run takes the
 * platform's for, told from the rows the run then writes: the relation of
 * each contact an insert creates — not one an earlier run copied — with the
 * account it goes in with, one the run writes before it or an earlier run
 * wrote. Undefined where the rows cannot tell — nothing is read on a delta
 * configuration, an upsert may update the contact, a mapping or a rule may
 * change what is sent, an object is left out or holds rows back —: the gate
 * then says how many at most ({@link relationsThePlatformMayMake}).
 *
 * @param input.ordered - The objects in the order the run writes them.
 * @param input.leftOut - Whether an object is left out, or holds rows back.
 * @param input.copied - The records of an object an earlier run copied, by
 *   the first fifteen characters of their id.
 * @param input.earlier - What earlier runs wrote, by source id.
 * @param input.takesAccount - Whether the target takes a contact's account.
 * @param input.read - The rows of an object, as the run reads them; absent
 *   where the gate reads none.
 */
export async function directRelationsAtTheGate(input: {
  ordered: readonly SyncObjectConfig[];
  leftOut: (objectApiName: string) => boolean;
  copied: (objectApiName: string) => ReadonlySet<string> | undefined;
  earlier?: ReadonlyMap<string, string>;
  takesAccount: () => Promise<boolean | undefined>;
  read?: (object: SyncObjectConfig) => Promise<ReadonlyArray<Record<string, unknown>>>;
}): Promise<number | undefined> {
  const { ordered, leftOut, copied, earlier, takesAccount, read } = input;
  const named = (name: string): SyncObjectConfig | undefined =>
    ordered.find((object) => object.objectApiName === name);
  const contact = named(CONTACT);
  const relations = named(ACCOUNT_CONTACT_RELATION);
  if (!contact || !relations || !mayMeetDirectRelations(relations)) return undefined;
  if (contact.operation === 'delete' || contact.excludedFields.includes(ACCOUNT_FIELD)) return 0;
  if (!read || contact.operation !== 'insert') return undefined;
  const sendsAsRead = (object: SyncObjectConfig): boolean =>
    object.fieldMappings.length === 0 &&
    object.addOnFields.length === 0 &&
    object.transformRules.length === 0;
  if (!sendsAsRead(contact) || !sendsAsRead(relations)) return undefined;
  if ([ACCOUNT, CONTACT, ACCOUNT_CONTACT_RELATION].some(leftOut)) return undefined;
  const idOf = (row: Readonly<Record<string, unknown>>): string | undefined =>
    isFilled(row['Id']) ? idKey(row['Id']) : undefined;
  try {
    const takes = await takesAccount();
    if (takes === undefined) return undefined;
    if (!takes) return 0;
    // The accounts in the target as each contact goes in.
    const accounts = new Set([...(earlier?.keys() ?? [])].map(idKey));
    const account = named(ACCOUNT);
    if (
      account &&
      (account.operation === 'insert' || account.operation === 'upsert') &&
      ordered.indexOf(account) < ordered.indexOf(contact)
    ) {
      for (const row of await read(account)) {
        const id = idOf(row);
        if (id !== undefined) accounts.add(id);
      }
    }
    const made = new Set<string>();
    for (const row of await read(contact)) {
      const id = idOf(row);
      if (id === undefined || !isFilled(row[ACCOUNT_FIELD])) continue;
      const own = idKey(row[ACCOUNT_FIELD]);
      if (copied(CONTACT)?.has(id) === true || !accounts.has(own)) continue;
      made.add(`${own}|${id}`);
    }
    if (made.size === 0) return 0;
    return (await read(relations)).filter((row) => {
      const id = idOf(row);
      const pair = pairOf(row);
      return (
        id !== undefined &&
        pair !== undefined &&
        copied(ACCOUNT_CONTACT_RELATION)?.has(id) !== true &&
        made.has(pair)
      );
    }).length;
  } catch {
    // A read that fails is the run's to meet at that object: here, the gate
    // says how many at most.
    return undefined;
  }
}

/**
 * How many of the relations a run's gate counts the platform may make
 * itself, at most: one a contact the run writes with its account.
 */
export function relationsThePlatformMayMake(
  objects: readonly SyncObjectConfig[],
  written: ReadonlyArray<{ objectApiName: string; operation: string; rows: number }>,
): number {
  const creating = (name: string): number =>
    written.find(
      ({ objectApiName, operation }) =>
        objectApiName === name && (operation === 'insert' || operation === 'upsert'),
    )?.rows ?? 0;
  const contact = objects.find(({ objectApiName }) => objectApiName === CONTACT);
  if (!contact || contact.excludedFields.includes(ACCOUNT_FIELD)) return 0;
  return Math.min(creating(CONTACT), creating(ACCOUNT_CONTACT_RELATION));
}

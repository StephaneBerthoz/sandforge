/**
 * The relations the platform makes of contacts with their accounts, as a Sync
 * takes them for the source's: the rule of `core/common/directRelations.ts`
 * handed a configuration's key and links, and what a Sync's result, its
 * simulation and its gate say of them.
 *
 * Sent as read, each was refused on a real org for the relation the target
 * holds already, so every Sync of accounts, contacts and relations ended
 * partial, and a role on a contact's own account was not copied.
 */

import {
  syncMatchKeyOf,
  type SyncObjectConfig,
  type SyncObjectResult,
  type SyncObjectSimulation,
  type SyncWriteCheck,
} from '@sandforge/shared';
import {
  ACCOUNT_FIELD,
  directRelationsLines,
  findDirectRelations,
  giveRelationsTheirFields,
  holds,
  idKey,
  isFilled,
  pairOf,
  type DirectRelation,
  type DirectRelationsSaid,
  type RelationRow,
} from '../../core/common/directRelations.js';
import {
  ACCOUNT,
  ACCOUNT_CONTACT_RELATION,
  CONTACT,
  TASK,
  linkedWithoutNote,
} from '../../core/common/platformRecords.js';
import type { ContactPointNeutralizer } from '../forge/stages/ContactPointNeutralizer.js';
import type { OperationOutcome } from './DataSync.js';
import type { LeavesToTarget } from './lateEdits.js';
import { neutralizeSyncRows } from './syncContactPoints.js';
import type { SyncRunLinks, WrittenContact } from './syncRowPreparation.js';
import { personContactsCheckLines, personContactsLines } from './personContacts.js';
import type { TargetWriteFields } from './targetWriteFields.js';

export {
  ACCOUNT_FIELD,
  RELATION_READS_PER_STATEMENT,
  directRelationsFell,
  directRelationsNotes,
  givenFieldsOf,
  relationsGiven,
  type DirectRelation,
  type DirectRelationsSaid,
  type RelationRow,
} from '../../core/common/directRelations.js';

/** A contact as a write sent it: the account it went in with, and whether it was created. */
export function writtenContactOf(
  payload: Readonly<Record<string, unknown>>,
  created: boolean,
): WrittenContact {
  const account = payload[ACCOUNT_FIELD];
  return { ...(typeof account === 'string' && account !== '' ? { account } : {}), created };
}

/** Whether the write of `config` may send a relation the platform has made. */
export function mayMeetDirectRelations(
  config: Pick<SyncObjectConfig, 'objectApiName' | 'operation'>,
): boolean {
  return (
    config.objectApiName === ACCOUNT_CONTACT_RELATION &&
    (config.operation === 'insert' || config.operation === 'upsert')
  );
}

/**
 * Of the rows a Sync's write would send, those the target holds the direct
 * relation of, by their place (`findDirectRelations`): the contacts it wrote
 * as its links say, and an upsert's rows found by the key it matches on.
 */
export async function directRelationsOf(input: {
  config: Pick<SyncObjectConfig, 'operation' | 'externalIdField' | 'matchKey'>;
  rows: readonly RelationRow[];
  fields: readonly string[];
  links: Pick<SyncRunLinks, 'contactWritten'>;
  query?: (soql: string) => Promise<ReadonlyArray<Record<string, unknown>>>;
  simulated?: boolean;
  currency?: string;
}): Promise<Map<number, DirectRelation>> {
  const { config, links, ...rest } = input;
  return findDirectRelations({
    ...rest,
    contactOf: (contactId) => links.contactWritten(contactId),
    ...(config.operation === 'upsert'
      ? { keys: syncMatchKeyOf(config) ?? [config.externalIdField ?? 'Id'] }
      : {}),
  });
}

/**
 * Give the relations the target holds the source's fields they lack
 * (`giveRelationsTheirFields`), the emails and phone numbers among them made
 * unreachable first, as those of the rows the write sends are.
 */
export async function giveDirectRelations(input: {
  rows: readonly RelationRow[];
  found: ReadonlyMap<number, DirectRelation>;
  fields: readonly string[];
  target: Pick<TargetWriteFields, 'fields'> | null;
  contactPoints?: ContactPointNeutralizer;
  /**
   * @param leaves - The fields of a relation someone filled since it was read,
   *   told from what each call reads before it goes, and left as they are.
   */
  update: (
    records: Record<string, unknown>[],
    leaves: LeavesToTarget,
  ) => Promise<OperationOutcome[]>;
}): Promise<DirectRelationsSaid> {
  const { rows, found, fields, target, contactPoints, update } = input;
  const described = target?.fields;
  const read = new Map([...found.values()].map(({ id, held }) => [idKey(id), held ?? {}]));
  const now = new Map<string, Readonly<Record<string, unknown>>>();
  const leaves: LeavesToTarget = (row, held) => {
    const before = read.get(idKey(row['Id']));
    if (!before) return [];
    const theirs = Object.keys(row).filter(
      (field) => field !== 'Id' && isFilled(held[field]) && !holds(before[field], held[field]),
    );
    if (theirs.length > 0) {
      // What the row still gives is none the relation keeps a value of its own of.
      const given = Object.entries(row).filter(([field]) => !theirs.includes(field));
      now.set(idKey(row['Id']), { ...before, ...held, ...Object.fromEntries(given) });
    }
    return theirs;
  };
  return giveRelationsTheirFields({
    rows,
    found,
    fields,
    ...(contactPoints && described
      ? {
          neutralize: (payloads: Record<string, unknown>[]) =>
            neutralizeSyncRows(contactPoints, ACCOUNT_CONTACT_RELATION, described, payloads),
          // Counted once the target took their relation, as those of a row written are.
          wrote: ({ payload }: RelationRow, sent: Readonly<Record<string, unknown>>) =>
            contactPoints.wrote(ACCOUNT_CONTACT_RELATION, payload, { sent }),
        }
      : {}),
    now,
    update: (records) => update(records, leaves),
  });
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

/**
 * The lines the command prints of the records a run linked to those the
 * platform makes itself: the contact role it wrote with an opportunity, the
 * tasks it wrote for an email, the relations it made of the contacts with their accounts, and the contacts it
 * wrote with person accounts.
 */
export function linkedToThePlatformLines(
  result: Pick<SyncObjectResult, 'writtenByThePlatform' | 'directRelations' | 'personContacts'> &
    Partial<Pick<SyncObjectResult, 'objectApiName' | 'operation' | 'linkedWithout'>>,
): string[] {
  const written = result.writtenByThePlatform;
  const tasks = result.objectApiName === TASK ? written : undefined;
  const roles = tasks ? undefined : written;
  const without = linkedWithoutNote(result.linkedWithout);
  return [
    ...(tasks
      ? [
          `${tasks.records} record(s) linked to the task the platform wrote for their email, not ` +
            `written; ${tasks.given} given the source's fields. Removing the run deletes ` +
            `${tasks.records === 1 ? 'it' : 'them'} with the rest.`,
        ]
      : []),
    ...(without !== undefined ? [without] : []),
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

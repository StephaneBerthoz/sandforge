/**
 * The contact of a person account.
 *
 * In an org with person accounts, the platform writes the contact of one
 * itself as it takes the account, and names it on the account
 * (`PersonContactId`). It takes none from anybody else: sent as a record of
 * its own, on a real org, 70 of 3,549 contacts were refused — "Cannot select
 * a person account" —, the target held each of them already, and every Sync
 * of accounts and contacts ended partial, the cases of those people held back
 * or written without them.
 *
 * So a run sends none of them. Once their account is in — written by this
 * run or an earlier one, or found in the target —, each is tied to the
 * contact the target holds with it, which what names it follows. What the
 * contact holds and the write of its account did not carry goes to the
 * account, under the account's names (`Level__c` is `Level__pc` there).
 *
 * No contact tied so was created by the run: removing the run deletes the
 * account, and the platform its contact with it.
 */

import {
  syncMatchKeyOf,
  type SyncObjectConfig,
  type SyncObjectResult,
  type SyncPersonContacts,
  type SyncWriteCheck,
} from '@sandforge/shared';
import { assertSoqlIdentifier, sanitizeSoqlValue } from '../../core/common/soqlValidator.js';
import {
  ACCOUNT,
  CONTACT,
  PERSON_ACCOUNT_FLAG,
  PERSON_CONTACT_FIELD,
  isPersonAccountRow,
  personContactsSoql,
} from '../../core/common/platformRecords.js';
import { CURRENCY_FIELD } from '../../core/common/recordCurrencies.js';
import type { TextsUnsure } from './syncAnonymization.js';
import { columnGroups } from '../../core/common/wideRead.js';
import { personAccountFieldOf } from '../dataops/personAccountMasking.js';
import { notSentAsRead } from './FieldMapping.js';
import type { OperationOutcome } from './DataSync.js';
import type { LeavesToTarget } from './lateEdits.js';
import type { HeldPersonContact, SyncRunLinks, WrittenAccount } from './syncRowPreparation.js';
import type { TargetWriteFields } from './targetWriteFields.js';

type Row = Readonly<Record<string, unknown>>;
type Query = (soql: string) => Promise<ReadonlyArray<Record<string, unknown>>>;

/** The accounts one read of their contacts names, and the keys one read of contacts does. */
export const PERSON_CONTACT_READS_PER_STATEMENT = 200;

/** The lookup of a contact at its account. */
const ACCOUNT_FIELD = 'AccountId';

/** Of a contact, what its account holds by itself, or the platform sets. */
const NOT_GIVEN: ReadonlySet<string> = new Set([
  'Id',
  'attributes',
  ACCOUNT_FIELD,
  'RecordTypeId',
  'OwnerId',
  PERSON_ACCOUNT_FLAG,
]);

/** An id by its first fifteen characters: the case-sensitive id both forms share. */
const idKey = (id: unknown): string => String(id).slice(0, 15);
const isFilled = (value: unknown): boolean => value !== null && value !== undefined && value !== '';

/** Whether an object of a run is Contact, whatever case its configuration names it in. */
export function isContact(config: Pick<SyncObjectConfig, 'objectApiName'>): boolean {
  return config.objectApiName.toLowerCase() === CONTACT.toLowerCase();
}

/** The account of a run's configuration that its write may carry fields of: not one it deletes. */
export function accountWrittenBy(
  objects: readonly SyncObjectConfig[],
): SyncObjectConfig | undefined {
  return objects.find(
    (object) =>
      object.objectApiName.toLowerCase() === ACCOUNT.toLowerCase() && object.operation !== 'delete',
  );
}

/**
 * Note the accounts a write of a target with person accounts took, and the
 * fields it carried: what the contact of each is told by, and what is left
 * for it to give. One set of fields stands for all the rows that carried it.
 *
 * @param payloads - What the write sent, one per outcome of `outcomes`.
 */
export function noteAccountsWritten(
  config: Pick<SyncObjectConfig, 'objectApiName' | 'operation'>,
  payloads: readonly Row[],
  outcomes: ReadonlyArray<Pick<OperationOutcome, 'success' | 'id' | 'created'> | undefined>,
  links: Pick<SyncRunLinks, 'noteAccountWritten'>,
): void {
  if (config.objectApiName.toLowerCase() !== ACCOUNT.toLowerCase()) return;
  if (config.operation === 'delete') return;
  const alike = new Map<string, WrittenAccount>();
  payloads.forEach((payload, at) => {
    const outcome = outcomes[at];
    if (!outcome?.success || typeof outcome.id !== 'string' || outcome.id === '') return;
    const names = Object.keys(payload).sort();
    const created = config.operation === 'insert' || outcome.created === true;
    // The write leaves the name of a person account out, which the platform
    // makes of its parts; one taken as a business account keeps it.
    const person = isFilled(payload['LastName']) && !names.includes('Name');
    const key = `${created}|${person}|${names.join(',')}`;
    let written = alike.get(key);
    if (!written) alike.set(key, (written = { created, person, fields: new Set(names) }));
    links.noteAccountWritten(outcome.id, written);
  });
}

/** Whether a contact is one the source does not say the kind of account of, its user not reading it. */
const saysNothing = (source: Row): boolean =>
  !(PERSON_ACCOUNT_FLAG in source) && isFilled(source[ACCOUNT_FIELD]);

/**
 * Whether some of these contacts, as the source holds them, may be of person
 * accounts: one says so, or says nothing in a source that has some.
 *
 * @param sourceHasPersonAccounts - Asked only when some do not say.
 */
export async function mayHoldPersonContacts(
  sources: readonly Row[],
  sourceHasPersonAccounts: () => Promise<boolean>,
): Promise<boolean> {
  if (sources.some(isPersonAccountRow)) return true;
  return sources.some(saysNothing) && sourceHasPersonAccounts();
}

/** The contact of a person account a run ties to the one the target holds. */
export interface PersonContactTie {
  /** Its place among the rows handed over. */
  at: number;
  /** The contact in the target; its own source id in a simulation that writes its account. */
  contactId: string;
  /** Its account in the target. */
  accountId: string;
  /** What the run wrote of that account; absent for one it did not write. */
  written?: WrittenAccount;
  /**
   * Set where an insert finds an account an earlier run of its configuration
   * wrote, and its contact in none of its pairs: that run was stopped, or
   * refused, before it gave the account what its contact holds. `written` is
   * then what that run wrote of it.
   */
  earlier?: true;
}

/** The contacts of person accounts among the rows of a run. */
export interface PersonContactsMet {
  ties: PersonContactTie[];
  /** Those it can tie to none, by their place: held back, and why. */
  held: Array<{ at: number; why: HeldPersonContact }>;
  /** Those the source does not say of, whose account could not be read, and why. */
  untold: Array<{ at: number; why: string }>;
}

const recordsOf = (count: number): string =>
  `${count} ${CONTACT} record${count === 1 ? '' : 's'} held back, not sent`;
const areContacts = (count: number): string =>
  count === 1 ? 'it is the contact of a person account' : 'they are contacts of person accounts';
/** The start of a line of the records that name one of them. */
const naming = (count: number, objectApiName: string, field: string): string =>
  `${count} ${objectApiName} record${count === 1 ? '' : 's'} held back, not sent: ` +
  `${count === 1 ? 'its' : 'their'} ${field}`;

/** Held back: the target holds no account of theirs. */
export const NO_ACCOUNT: HeldPersonContact = {
  group: 'personAccountNotWritten',
  reason:
    'PERSON_ACCOUNT_NOT_WRITTEN: it is the contact of a person account, which the platform writes ' +
    'with its account, and the target holds no such account.',
  say: (count) =>
    `PERSON_ACCOUNT_NOT_WRITTEN: ${recordsOf(count)}: ${areContacts(count)}, which the platform ` +
    `writes with ${count === 1 ? 'its' : 'their'} account, and the target holds no such account. ` +
    'Add Account to the objects of the Sync, with a filter that reads those accounts: the ' +
    'contacts come with them.',
};

/** Held back: this run could not write their account. */
export const ACCOUNT_REFUSED: HeldPersonContact = {
  group: 'personAccountRefused',
  reason:
    'PERSON_ACCOUNT_NOT_WRITTEN: it is the contact of a person account this run could not write.',
  say: (count) =>
    `PERSON_ACCOUNT_NOT_WRITTEN: ${recordsOf(count)}: ${areContacts(count)} this run could not ` +
    `write. The lines of Account say why: put that right and run the Sync again, the contacts ` +
    'come with their accounts.',
  named: {
    reason: (field) =>
      `PARENT_REFUSED: its ${field} names the contact of a person account this run could not write.`,
    say: (count, objectApiName, field) =>
      `PARENT_REFUSED: ${naming(count, objectApiName, field)} names the contact of a person ` +
      'account this run could not write. The lines of Account say why: put that right and run ' +
      'the Sync again.',
  },
};

/** Held back: the target would not say which contact their account has. */
export function notLookedUp(why: string): HeldPersonContact {
  return {
    group: 'personContactNotLookedUp',
    reason: `PERSON_CONTACT_NOT_LOOKED_UP: which contact the target holds with its person account could not be read (${why}).`,
    say: (count) =>
      `PERSON_CONTACT_NOT_LOOKED_UP: ${recordsOf(count)}: ${areContacts(count)}, and which contact ` +
      `the target holds with ${count === 1 ? 'its' : 'each'} account could not be read (${why}). ` +
      'Run the Sync again.',
    named: {
      reason: (field) =>
        `PERSON_CONTACT_NOT_LOOKED_UP: whether its ${field} names the contact of a person account, and which the target holds, could not be read (${why}).`,
      say: (count, objectApiName, field) =>
        `PERSON_CONTACT_NOT_LOOKED_UP: ${naming(count, objectApiName, field)} may name the ` +
        `contact of a person account, and which one the target holds could not be read (${why}). ` +
        'Run the Sync again.',
    },
  };
}

/** The fields the write of a contact finds its record by: none for an insert, which finds none. */
function keysOf(
  config: Pick<SyncObjectConfig, 'operation' | 'externalIdField' | 'matchKey'>,
): readonly string[] {
  const matched = syncMatchKeyOf(config);
  if (matched) return matched;
  if (config.operation === 'upsert') return [config.externalIdField ?? 'Id'];
  return config.operation === 'insert' ? [] : ['Id'];
}

/**
 * The contacts the target holds under the keys of these rows, by the place of
 * the row: one whose key finds a single contact.
 *
 * @param persons - Whether those of person accounts are looked for, or the others.
 */
async function byTheirKey(
  rows: ReadonlyArray<{ at: number; record: Row }>,
  keys: readonly string[],
  query: Query,
  persons = true,
): Promise<Map<number, { contactId: string; accountId?: string }>> {
  const found = new Map<number, { contactId: string; accountId?: string }>();
  const valueOf = (record: Row, key: string): string | undefined => {
    const value = record[key];
    if (!isFilled(value)) return undefined;
    return key === 'Id' ? idKey(value) : String(value).toLowerCase();
  };
  const told = rows.filter(({ record }) => keys.every((key) => valueOf(record, key) !== undefined));
  const [first] = keys;
  if (first === undefined || told.length === 0) return found;
  const columns = [...new Set(['Id', ACCOUNT_FIELD, ...keys])].map((key) =>
    assertSoqlIdentifier(key),
  );
  const signature = (record: Row): string =>
    keys.map((key) => valueOf(record, key) ?? '').join('\u0000');
  const held = new Map<string, Array<Record<string, unknown>>>();
  const asked = new Map(told.map(({ record }) => [valueOf(record, first), record[first]]));
  const values = [...asked.values()];
  for (let from = 0; from < values.length; from += PERSON_CONTACT_READS_PER_STATEMENT) {
    const named = values
      .slice(from, from + PERSON_CONTACT_READS_PER_STATEMENT)
      .map((value) =>
        typeof value === 'number' || typeof value === 'boolean'
          ? String(value)
          : `'${sanitizeSoqlValue(String(value))}'`,
      )
      .join(', ');
    for (const contact of await query(
      `SELECT ${columns.join(', ')} FROM ${CONTACT} ` +
        `WHERE ${PERSON_ACCOUNT_FLAG} = ${persons} AND ${first} IN (${named})`,
    )) {
      const key = signature(contact);
      held.set(key, [...(held.get(key) ?? []), contact]);
    }
  }
  for (const { at, record } of told) {
    const [contact, another] = held.get(signature(record)) ?? [];
    if (!contact || another || typeof contact['Id'] !== 'string') continue;
    found.set(at, {
      contactId: contact['Id'],
      ...(isFilled(contact[ACCOUNT_FIELD]) ? { accountId: String(contact[ACCOUNT_FIELD]) } : {}),
    });
  }
  return found;
}

/**
 * Of the contacts a run is about to write in a target with person accounts,
 * those the platform writes with their account: each tied to the contact the
 * target holds, or held back where it holds none.
 *
 * A contact whose account the target took as a business one goes as any
 * contact. So does one the source does not say of, its user not reading
 * `IsPersonAccount`, unless the target's own account tells it: the only
 * contact of an account that is a person account there.
 *
 * @param input.rows - Each contact as the source read it, and as the write would send it.
 * @param input.sourceHasPersonAccounts - Asked only when some rows do not say of themselves.
 * @param input.simulated - Whether nothing is written: an account the run
 *   would write has no contact to read yet, and its own stands for it.
 */
export async function personContactsOf(input: {
  config: Pick<SyncObjectConfig, 'objectApiName' | 'operation' | 'externalIdField' | 'matchKey'>;
  rows: ReadonlyArray<{ source: Row | undefined; record: Row }>;
  links: Pick<SyncRunLinks, 'targetOf' | 'refusedObjectOf' | 'accountWritten'>;
  sourceHasPersonAccounts: () => Promise<boolean>;
  query?: Query;
  simulated?: boolean;
}): Promise<PersonContactsMet> {
  const { config, rows, links, query, simulated = false } = input;
  const met: PersonContactsMet = { ties: [], held: [], untold: [] };
  const flagged: number[] = [];
  const unsaid: number[] = [];
  rows.forEach(({ source }, at) => {
    if (!source) return;
    if (isPersonAccountRow(source)) flagged.push(at);
    else if (saysNothing(source)) unsaid.push(at);
  });
  const deletes = config.operation === 'delete';
  const asked =
    !deletes && unsaid.length > 0 && (await input.sourceHasPersonAccounts()) ? unsaid : [];
  if (flagged.length + asked.length === 0) return met;
  const hold = (at: number, why: HeldPersonContact): void => {
    met.held.push({ at, why });
  };
  const words = (err: unknown): string => (err instanceof Error ? err.message : String(err));
  const keys = keysOf(config);
  const keyed = (places: readonly number[], persons = true) =>
    query
      ? byTheirKey(
          places.map((at) => ({ at, record: rows[at].record })),
          keys,
          query,
          persons,
        )
      : Promise.resolve(new Map<number, { contactId: string; accountId?: string }>());

  // Deleted by itself, the platform refuses it: it goes with its account. One
  // the target holds as a contact of its own is deleted as any.
  if (deletes) {
    const plain = await keyed(flagged, false).catch(() => new Map<number, never>());
    for (const at of flagged) {
      if (!plain.has(at)) met.ties.push({ at, contactId: '', accountId: '' });
    }
    return met;
  }

  // Their accounts in the target: those the run or an earlier one wrote, or
  // those of the same id, between two sandboxes of one production.
  const accountOf = new Map<number, string>();
  const toRead = new Set<string>();
  const byAccount = new Map<string, number>();
  for (const at of [...flagged, ...asked]) {
    const own = rows[at].source?.[ACCOUNT_FIELD];
    if (typeof own !== 'string' || own === '') continue;
    const copy = links.targetOf(own);
    if (copy === undefined && links.refusedObjectOf(own) !== undefined) {
      if (isPersonAccountRow(rows[at].source ?? {})) hold(at, ACCOUNT_REFUSED);
      continue;
    }
    const account = copy ?? own;
    accountOf.set(at, account);
    byAccount.set(idKey(account), (byAccount.get(idKey(account)) ?? 0) + 1);
    if (!simulated || !links.accountWritten(account)) toRead.add(account);
  }
  /** The contact of each account the target holds; null for one that is no person account. */
  const contactOf = new Map<string, string | null>();
  let unread: string | undefined;
  const accounts = [...toRead];
  if (accounts.length > 0 && !query) unread = 'the target cannot be read here';
  for (let from = 0; query && from < accounts.length; from += PERSON_CONTACT_READS_PER_STATEMENT) {
    try {
      for (const account of await query(
        personContactsSoql(accounts.slice(from, from + PERSON_CONTACT_READS_PER_STATEMENT)),
      )) {
        const contact = account[PERSON_CONTACT_FIELD];
        contactOf.set(idKey(account['Id']), isFilled(contact) ? String(contact) : null);
      }
    } catch (err: unknown) {
      unread = words(err);
      break;
    }
  }

  const heldAlready = new Set(met.held.map(({ at }) => at));
  const lacking: number[] = [];
  const says = new Set(flagged);
  for (const at of [...flagged, ...asked]) {
    if (heldAlready.has(at)) continue;
    const account = accountOf.get(at);
    const written = account === undefined ? undefined : links.accountWritten(account);
    if (account !== undefined) {
      // A contact the source does not say of shares no account with another.
      if (!says.has(at) && byAccount.get(idKey(account)) !== 1) continue;
      if (simulated && written) {
        const own = rows[at].source?.['Id'];
        if (written.person && typeof own === 'string') {
          met.ties.push({ at, contactId: own, accountId: account, written });
        }
        continue;
      }
      const contact = contactOf.get(idKey(account));
      if (contact === null) continue;
      if (contact !== undefined) {
        met.ties.push({
          at,
          contactId: contact,
          accountId: account,
          ...(written ? { written } : {}),
        });
        continue;
      }
    }
    if (says.has(at)) lacking.push(at);
    else if (unread !== undefined) met.untold.push({ at, why: unread });
  }
  if (lacking.length === 0) return met;
  // The target holds no account of theirs under the id told: an update and an
  // upsert find the contact itself by its key.
  let byKey = new Map<number, { contactId: string; accountId?: string }>();
  try {
    if (unread === undefined && keys.length > 0) byKey = await keyed(lacking);
  } catch (err: unknown) {
    unread = words(err);
  }
  for (const at of lacking) {
    const found = byKey.get(at);
    if (found?.accountId !== undefined) {
      const written = links.accountWritten(found.accountId);
      met.ties.push({
        at,
        contactId: found.contactId,
        accountId: found.accountId,
        ...(written ? { written } : {}),
      });
    } else {
      hold(at, unread === undefined ? NO_ACCOUNT : notLookedUp(unread));
    }
  }
  return met;
}

/** What the run gives an account of what its contact holds. */
export interface PersonAccountGiven {
  tie: PersonContactTie;
  /** The account as an update sends it, its `Id` in the target. */
  record: Record<string, unknown>;
  /** The account as the source holds it: its id, and the lookups its fields name. */
  source: Record<string, unknown>;
}

/** What {@link accountsGiven} reads. */
export interface AccountsGivenInput {
  config: Pick<SyncObjectConfig, 'operation' | 'addOnFields' | 'transformRules'>;
  ties: readonly PersonContactTie[];
  /** Each contact of `ties`, by its place: as the source holds it, and as the write would send it. */
  rowAt: (at: number) => { source: Row; record: Row };
  /** The contact with its mappings alone, before the run anonymizes it; absent for a run that does not. */
  asRead?: (at: number) => Row;
  /** The account's own object of the run, when it writes it. */
  account?: SyncObjectConfig;
  /** The fields the target takes on an update of an account. */
  target: Pick<TargetWriteFields, 'creatable' | 'updatable'>;
  /**
   * Anonymizes rows of Account in place, as the run anonymizes its accounts,
   * and says per row which texts may still name someone.
   */
  anonymize?: (
    rows: Record<string, unknown>[],
    sources: Record<string, unknown>[],
  ) => Promise<TextsUnsure>;
}

/**
 * What to give each account of what its contact holds: the fields its own
 * write did not carry, by the account's names, of those the target takes.
 * Never one the configuration leaves out of the account, maps elsewhere or
 * matches it on. An insert gives an account it created, or an earlier run of
 * its configuration that did not give it ({@link accountsStillWithout}), and
 * leaves one the target held; an update and an upsert write over both.
 *
 * Under a run that anonymizes, each value is the one the account's own rule
 * gives it; a field no rule of the account changes takes the contact's.
 */
export async function accountsGiven(input: AccountsGivenInput): Promise<{
  given: PersonAccountGiven[];
  kept: number;
}> {
  const { config, ties, rowAt, asRead, account, target, anonymize } = input;
  const taken = target.updatable ?? target.creatable;
  const left = new Set(
    account
      ? [
          ...notSentAsRead(account.fieldMappings, account.excludedFields),
          ...account.addOnFields.map((field) => field.fieldApiName.toLowerCase()),
          ...keysOf(account).map((field) => field.toLowerCase()),
        ]
      : [],
  );
  /** The fields the configuration gives the contact a value of its own in. */
  const itsOwn = new Set([
    ...config.addOnFields.map((field) => field.fieldApiName),
    ...config.transformRules.flatMap((rule) => (rule.field ? [rule.field] : [])),
  ]);
  const given: Array<PersonAccountGiven & { from: Map<string, string>; raw: Row }> = [];
  let kept = 0;
  const done = new Set<string>();
  for (const tie of ties) {
    const created = tie.written?.created === true;
    if (config.operation === 'insert' && !created) {
      kept++;
      continue;
    }
    if (done.has(idKey(tie.accountId))) continue;
    done.add(idKey(tie.accountId));
    const { source, record } = rowAt(tie.at);
    const fields: Record<string, unknown> = {};
    const from = new Map<string, string>();
    for (const [name, value] of Object.entries(record)) {
      if (NOT_GIVEN.has(name) || value === undefined || name === CURRENCY_FIELD) continue;
      const field = personAccountFieldOf(name);
      if (field === undefined || !taken.has(field) || left.has(field.toLowerCase())) continue;
      if (tie.written?.fields.has(field)) continue;
      // Of an account a run created, an empty field is empty already.
      if (created && !isFilled(value)) continue;
      fields[field] = value;
      from.set(field, name);
    }
    if (from.size === 0) continue;
    // Beside an amount, the currency it is in.
    if (isFilled(record[CURRENCY_FIELD]) && taken.has(CURRENCY_FIELD)) {
      fields[CURRENCY_FIELD] = record[CURRENCY_FIELD];
    }
    given.push({
      tie,
      record: { Id: tie.accountId, ...fields },
      source: asAccount(source),
      from,
      raw: asRead?.(tie.at) ?? {},
    });
  }
  if (anonymize && given.length > 0) {
    const read = given.map(({ from, raw }) =>
      Object.fromEntries([...from].map(([field, name]) => [field, raw[name]])),
    );
    const masked = read.map((row) => ({ ...row }));
    const unsure = await anonymize(
      masked,
      given.map(({ source }) => source),
    );
    given.forEach(({ record, from }, k) => {
      for (const [field, name] of from) {
        if (itsOwn.has(name)) continue;
        if (unsure?.[k]?.has(field)) delete record[field];
        else if (masked[k][field] !== read[k][field]) record[field] = masked[k][field];
      }
    });
  }
  return {
    given: given
      .filter(({ record }) => holdsAField(record))
      .map(({ tie, record, source }) => ({ tie, record, source })),
    kept,
  };
}

/** Whether an update of an account carries more than its id and a currency. */
const holdsAField = (record: Row): boolean =>
  Object.keys(record).some((field) => field !== 'Id' && field !== CURRENCY_FIELD);

/**
 * `given`, its accounts an earlier run created given the fields the target
 * holds empty alone: someone may have set the others since, and an insert
 * writes over nothing. One that lacks none is left out.
 *
 * @throws What the target answered a read it refused.
 */
export async function accountsStillWithout(
  given: readonly PersonAccountGiven[],
  query: Query | undefined,
): Promise<PersonAccountGiven[]> {
  const asked = given.filter(({ tie }) => tie.earlier);
  if (asked.length === 0) return [...given];
  if (!query) throw new Error('the target cannot be read here');
  const fields = new Set(asked.flatMap(({ record }) => Object.keys(record)));
  fields.delete(CURRENCY_FIELD);
  const held = new Map<string, Row>();
  for (let from = 0; from < asked.length; from += PERSON_CONTACT_READS_PER_STATEMENT) {
    const ids = asked
      .slice(from, from + PERSON_CONTACT_READS_PER_STATEMENT)
      .map(({ tie }) => `'${sanitizeSoqlValue(tie.accountId)}'`)
      .join(', ');
    for (const columns of columnGroups([...fields].map((name) => assertSoqlIdentifier(name)))) {
      for (const row of await query(
        `SELECT ${columns.join(', ')} FROM ${ACCOUNT} WHERE Id IN (${ids})`,
      )) {
        const key = idKey(row['Id']);
        held.set(key, { ...held.get(key), ...row });
      }
    }
  }
  return given.flatMap((one) => {
    if (!one.tie.earlier) return [one];
    const there = held.get(idKey(one.tie.accountId));
    const lacks = (field: string): boolean => there !== undefined && !isGiven(there[field]);
    const record = Object.fromEntries(
      Object.entries(one.record).filter(
        ([field]) => field === 'Id' || field === CURRENCY_FIELD || lacks(field),
      ),
    );
    return holdsAField(record) ? [{ ...one, record }] : [];
  });
}

/** Whether an account holds a value someone gave it: an unticked box is what the platform gives one no write carried. */
const isGiven = (value: unknown): boolean => isFilled(value) && value !== false;

/**
 * What the update of `given` leaves of an account an earlier run created: each
 * field {@link accountsStillWithout} read empty that holds a value by the time
 * its call goes. `none` tells an account the update gives nothing, someone
 * having filled in all it lacked.
 */
export function filledSince(given: readonly PersonAccountGiven[]): {
  leaves: LeavesToTarget;
  none: (accountId: string) => boolean;
} {
  const earlier = new Set(given.flatMap(({ tie }) => (tie.earlier ? [idKey(tie.accountId)] : [])));
  const nothing = new Set<string>();
  return {
    leaves: (row, held) => {
      const key = idKey(row['Id']);
      if (!earlier.has(key)) return [];
      // One that holds what the row carries has it from a call of the run whose answer was lost.
      const theirs = Object.keys(row).filter(
        (field) =>
          field !== 'Id' &&
          field !== CURRENCY_FIELD &&
          isGiven(held[field]) &&
          held[field] !== row[field],
      );
      if (theirs.length === 0) return [];
      const left = Object.fromEntries(
        Object.entries(row).filter(([field]) => !theirs.includes(field)),
      );
      if (holdsAField(left)) return theirs;
      nothing.add(key);
      return Object.keys(row).filter((field) => field !== 'Id');
    },
    none: (accountId) => nothing.has(idKey(accountId)),
  };
}

/** The account a contact of the source is the person of, as far as the contact tells it. */
function asAccount(contact: Row): Record<string, unknown> {
  const account: Record<string, unknown> = {
    Id: contact[ACCOUNT_FIELD],
    [PERSON_ACCOUNT_FLAG]: true,
    [PERSON_CONTACT_FIELD]: contact['Id'],
  };
  for (const [name, value] of Object.entries(contact)) {
    if (NOT_GIVEN.has(name)) continue;
    const field = name === CURRENCY_FIELD ? name : personAccountFieldOf(name);
    if (field !== undefined) account[field] = value;
  }
  return account;
}

/**
 * Of the contacts of the target a delta run is to delete, as the source
 * deleted theirs, those that are no person account's: the platform refuses to
 * delete one by itself, and deletes it with its account.
 *
 * @throws What the target answered a read it refused.
 */
export async function deletedWithTheirAccount(
  ids: readonly string[],
  query: Query,
): Promise<{ ids: string[]; note?: string }> {
  const persons = new Set<string>();
  for (let from = 0; from < ids.length; from += PERSON_CONTACT_READS_PER_STATEMENT) {
    const named = ids
      .slice(from, from + PERSON_CONTACT_READS_PER_STATEMENT)
      .map((id) => `'${sanitizeSoqlValue(id)}'`)
      .join(', ');
    for (const contact of await query(
      `SELECT Id FROM ${CONTACT} WHERE ${PERSON_ACCOUNT_FLAG} = true AND Id IN (${named})`,
    )) {
      persons.add(idKey(contact['Id']));
    }
  }
  const left = ids.filter((id) => !persons.has(idKey(id)));
  const count = ids.length - left.length;
  if (count === 0) return { ids: left };
  return {
    ids: left,
    note:
      `${count} contact(s) deleted in the source not deleted here: contacts of person accounts, ` +
      'which the platform deletes with their account. A Sync that carries the deletions of ' +
      'Account deletes both.',
  };
}

/** The object of the update that gives accounts what their contacts hold. */
export function accountUpdateOf(contact: Pick<SyncObjectConfig, 'batchSize'>): SyncObjectConfig {
  return {
    objectApiName: ACCOUNT,
    operation: 'update',
    fieldMappings: [],
    transformRules: [],
    excludedFields: [],
    addOnFields: [],
    batchSize: contact.batchSize,
    insertOrder: 0,
  };
}

/** An object's result, with the contacts tied to those of their accounts counted and said. */
export function withPersonContacts(
  result: SyncObjectResult,
  said: SyncPersonContacts | undefined,
): SyncObjectResult {
  if (!said || said.records === 0) return result;
  return { ...result, skipped: result.skipped + said.records, personContacts: said };
}

const accountsOf = (count: number): string =>
  count === 1 ? '1 of the accounts' : `${count} of the accounts`;
const keptWords = (kept: number): string =>
  `${accountsOf(kept)} ${kept === 1 ? 'was' : 'were'} in the target before: an insert writes over ` +
  `no record, and ${kept === 1 ? 'it keeps its' : 'they keep their'} fields as they are`;

/** The lines the command prints of the contacts of person accounts a run tied. */
export function personContactsLines(
  result: Pick<SyncObjectResult, 'personContacts'> & Partial<Pick<SyncObjectResult, 'operation'>>,
): string[] {
  const said = result.personContacts;
  if (!said) return [];
  if (result.operation === 'delete') {
    return [
      `${said.records} record(s) left as they are: contacts of person accounts, which the ` +
        'platform deletes with their account and never by themselves.',
    ];
  }
  const { records, given, kept, notReached, refusal, without } = said;
  return [
    `${records} record(s) written by the platform with their person account, not sent: each linked ` +
      `to the contact the target holds with it; ${given} of the accounts given the fields of ` +
      `their contact ${given === 1 ? 'its' : 'their'} own write did not carry.`,
    ...(kept ? [`${keptWords(kept)}.`] : []),
    ...(without
      ? [
          `${accountsOf(without.records)} given without ${without.fields.join(', ')}, which the ` +
            'target does not take there.',
        ]
      : []),
    ...(notReached
      ? [
          `${accountsOf(notReached)} ${notReached === 1 ? 'was' : 'were'} not given the fields of ` +
            `${notReached === 1 ? 'its' : 'their'} contact: the run was stopped first, and the ` +
            'next run gives them.',
        ]
      : []),
    ...(refusal !== undefined ? [`An account was not given its contact's fields: ${refusal}`] : []),
  ];
}

/** What a simulation says of them, and of the fields it would give their accounts. */
export function personContactsNotes(
  config: Pick<SyncObjectConfig, 'operation'>,
  said: Pick<SyncPersonContacts, 'records' | 'given' | 'kept'>,
  fields: readonly string[],
): string[] {
  if (said.records === 0) return [];
  if (config.operation === 'delete') {
    return personContactsLines({ operation: 'delete', personContacts: said });
  }
  return [
    `${said.records} record(s) written by the platform with their person account, not sent: each ` +
      'would be linked to the contact the target holds with it.',
    ...(said.given > 0
      ? [
          `${accountsOf(said.given)} would be given what ${said.given === 1 ? 'its' : 'their'} ` +
            `contact holds and ${said.given === 1 ? 'its' : 'their'} own write does not carry ` +
            `(${fields.join(', ')}).`,
        ]
      : []),
    ...(said.kept ? [`${keptWords(said.kept)}.`] : []),
  ];
}

/** The lines the command prints of them under what a run's gate counted. */
export function personContactsCheckLines(
  check: Pick<SyncWriteCheck, 'personContactsLinked' | 'personAccountsUpdated'>,
): string[] {
  const { personContactsLinked = 0, personAccountsUpdated = 0 } = check;
  return [
    ...(personContactsLinked > 0
      ? [
          `  not counted: ${personContactsLinked} ${CONTACT} record(s) the platform writes itself ` +
            'with their person account: the run links each and does not send it',
        ]
      : []),
    ...(personAccountsUpdated > 0
      ? [
          `  of them, up to ${personAccountsUpdated} ${ACCOUNT} record(s) updated with what their ` +
            'contact holds and their own write does not carry',
        ]
      : []),
  ];
}

/** What a run's gate counts of the contacts of person accounts. */
export interface PersonContactsCounted {
  /** The contacts the run ties and does not send. */
  linked: number;
  /** The accounts it may update with what they hold, at most. */
  updated: number;
}

/**
 * The contacts of person accounts a run's gate counted that the run ties and
 * does not send, and the accounts it may give their fields: at most, no row
 * being read. Undefined where the run sends each as any contact: the target
 * has no person accounts, or none was counted.
 *
 * @param input.persons - The contacts of person accounts the source counted.
 * @param input.copied - Of them, those an earlier run copied or linked.
 * @param input.wholeAccounts - Whether the run reads every account its
 *   contacts are of, and not those changed since the last run alone.
 * @param input.sourceFields - The fields the source's user reads of an
 *   object; undefined where the source does not say.
 */
export async function personContactsAtTheGate(input: {
  contact: SyncObjectConfig;
  account: SyncObjectConfig | undefined;
  target: Pick<TargetWriteFields, 'personAccounts' | 'creatable' | 'updatable'> | undefined;
  persons: number;
  copied: () => Promise<number>;
  wholeAccounts: boolean;
  sourceFields: (objectApiName: string) => Promise<readonly string[] | undefined>;
}): Promise<PersonContactsCounted | undefined> {
  const { contact, account, target, persons } = input;
  if (target?.personAccounts !== true || persons <= 0) return undefined;
  const linked = Math.max(0, persons - (await input.copied()));
  if (linked === 0) return undefined;
  const inserts = contact.operation === 'insert';
  if (contact.operation === 'delete' || (inserts && !account)) return { linked, updated: 0 };
  // An account the run does not write, or may not read: every one is given.
  if (!inserts && (!account || !input.wholeAccounts)) return { linked, updated: linked };
  const [held, carried] = await Promise.all([
    input.sourceFields(CONTACT),
    input.sourceFields(ACCOUNT),
  ]);
  if (!held || !carried) return { linked, updated: 0 };
  const taken = target.updatable ?? target.creatable;
  const byTheAccount = new Set([
    ...carried,
    ...(account ? notSentAsRead(account.fieldMappings, account.excludedFields) : []),
  ]);
  const lower = new Set([...byTheAccount].map((name) => name.toLowerCase()));
  const without = notSentAsRead(contact.fieldMappings, contact.excludedFields);
  const beyond = held.some((name) => {
    if (NOT_GIVEN.has(name) || name === CURRENCY_FIELD || without.has(name.toLowerCase())) {
      return false;
    }
    const field = personAccountFieldOf(name);
    return field !== undefined && taken.has(field) && !lower.has(field.toLowerCase());
  });
  return { linked, updated: beyond ? linked : 0 };
}

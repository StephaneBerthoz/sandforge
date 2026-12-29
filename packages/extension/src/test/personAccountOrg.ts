/**
 * An org with person accounts, in miniature, as a Sync writes to it and reads
 * it: records in memory, describes, inserts, updates, upserts and deletes,
 * and the few statements a run asks.
 *
 * It answers as two scratch orgs with person accounts did:
 *
 * - an account taken with a last name is a person account, and the org writes
 *   its contact itself, with the values the account holds under its own names
 *   (`PersonEmail`, `Level__pc`), and names it in `PersonContactId`;
 * - a contact sent with such an account is refused, `INVALID_CROSS_REFERENCE_KEY:
 *   Cannot select a person account`;
 * - that contact is deleted with its account, and refused on its own;
 * - an update of the account's fields changes its contact's, and one of the
 *   contact's its account's;
 * - it dates each record as it takes and changes it (`now`), a person
 *   account and its contact together;
 * - a lookup at a record it does not hold is refused, the field named;
 * - a field the describe does not let the user set is refused, as is one the
 *   object does not have in a statement (`INVALID_FIELD`), in its subquery or
 *   through a relationship included: this org's own describe first, then the
 *   real one's (`realDescribes.ts`).
 *
 * Made without person accounts, it has none of their fields, and takes an
 * account and a contact as any other.
 */

import {
  personAccountFieldOf,
  contactFieldHeldIn,
} from '../modules/dataops/personAccountMasking.js';
import type { OperationOutcome } from '../modules/sync/DataSync.js';
import { targetWriteFieldsOf, type TargetWriteFields } from '../modules/sync/targetWriteFields.js';
import { writeAsTheOrg, type RealDescribesOptions } from './realDescribes.js';
import { readAsTheOrg } from './realReads.js';

/** Who asks the real org's describes, as a survey names it. */
const ASKED_BY = { fake: 'personAccountOrg' };

/** A record of the org, or of a source, by its fields. */
export type OrgRow = Record<string, unknown>;

/** The words the org refuses the contact of a person account with. */
export const NOT_A_PERSON_ACCOUNT = 'INVALID_CROSS_REFERENCE_KEY: Cannot select a person account';

/** The words it refuses the delete of that contact with. */
export const PERSON_CONTACT_STAYS =
  'INVALID_PERSON_ACCOUNT_OPERATION: cannot reference person contact';

/** The dates the org gives a record. */
const DATES = ['CreatedDate', 'LastModifiedDate'];

/** What an org's describe says of a field, as much as a Sync reads of it. */
interface Field {
  name: string;
  type: string;
  createable: boolean;
  updateable: boolean;
  nillable: boolean;
  referenceTo?: string[];
  externalId?: boolean;
  idLookup?: boolean;
  length?: number;
}

const text = (name: string, over: Partial<Field> = {}): Field => ({
  name,
  type: 'string',
  createable: true,
  updateable: true,
  nillable: true,
  length: 255,
  ...over,
});
const lookup = (name: string, referenceTo: string[], over: Partial<Field> = {}): Field => ({
  name,
  type: 'reference',
  createable: true,
  updateable: true,
  nillable: true,
  referenceTo,
  ...over,
});
const fixed = (field: Field): Field => ({ ...field, createable: false, updateable: false });
const flag = (name: string): Field => fixed(text(name, { type: 'boolean', nillable: false }));

/** The fields of a contact its person account holds, beside those of the same name. */
const OF_THE_CONTACT: readonly Field[] = [
  text('Email', { type: 'email', length: 80 }),
  text('Level__c'),
  text('Notes__c', { type: 'textarea', length: 32000 }),
  text('Key__c', { externalId: true, idLookup: true }),
  lookup('Mentor__c', ['Contact']),
];

/** The objects a test copies, and their fields. */
function fieldsOf(personAccounts: boolean): Record<string, Field[]> {
  const names = [text('LastName', { length: 80 }), text('FirstName', { length: 40 })];
  const persons = personAccounts
    ? [
        ...names,
        ...OF_THE_CONTACT.map((field) => ({
          ...field,
          name: personAccountFieldOf(field.name) ?? field.name,
        })),
        flag('IsPersonAccount'),
        fixed(lookup('PersonContactId', ['Contact'])),
      ]
    : [];
  return {
    Account: [
      text('Name'),
      text('Phone', { type: 'phone', length: 40 }),
      text('Industry'),
      text('Number__c', { externalId: true, idLookup: true }),
      lookup('Primary_Contact__c', ['Contact']),
      ...persons,
    ],
    Contact: [
      { ...names[0], nillable: false },
      names[1],
      text('Phone', { type: 'phone', length: 40 }),
      ...OF_THE_CONTACT,
      lookup('AccountId', ['Account']),
      lookup('ReportsToId', ['Contact']),
      ...(personAccounts ? [flag('IsPersonAccount')] : []),
    ],
    Case: [text('Subject'), lookup('ContactId', ['Contact']), lookup('AccountId', ['Account'])],
    Task: [text('Subject'), lookup('WhoId', ['Contact', 'Lead'])],
    Visit__c: [text('Name'), lookup('Guest__c', ['Contact'], { nillable: false })],
    Opportunity: [text('Name', { nillable: false }), lookup('AccountId', ['Account'])],
    OpportunityContactRole: [
      lookup('OpportunityId', ['Opportunity'], { nillable: false, updateable: false }),
      lookup('ContactId', ['Contact'], { nillable: false }),
      text('Role'),
    ],
    AccountContactRelation: [
      lookup('AccountId', ['Account'], { nillable: false, updateable: false }),
      lookup('ContactId', ['Contact'], { nillable: false, updateable: false }),
      flag('IsDirect'),
      text('Roles'),
    ],
  };
}

const PREFIX: Record<string, string> = {
  Account: '001',
  Contact: '003',
  Case: '500',
  Task: '00T',
  Visit__c: 'a01',
  Opportunity: '006',
  OpportunityContactRole: '00K',
  AccountContactRelation: '07k',
};

const filled = (value: unknown): boolean => value !== null && value !== undefined && value !== '';
const sameId = (a: unknown, b: unknown): boolean =>
  typeof a === 'string' && typeof b === 'string' && a.slice(0, 15) === b.slice(0, 15);

/** A write the org was sent. */
export interface OrgWrite {
  operation: 'insert' | 'update' | 'upsert' | 'delete';
  object: string;
  records: OrgRow[];
}

/** See the module's comment. */
export class PersonAccountOrg {
  /** Its records, by id, each with its object. */
  readonly held = new Map<string, OrgRow & { object: string }>();
  /** Every write it was sent, in order. */
  readonly sent: OrgWrite[] = [];
  /** The time it dates what it takes and changes with. */
  now = '2026-10-13T09:00:00.000+0000';
  /** Every statement it was asked, in order. */
  readonly asked: string[] = [];
  private readonly fields: Record<string, Field[]>;
  private next = 100;

  constructor(readonly personAccounts = true) {
    this.fields = fieldsOf(personAccounts);
  }

  /** The functions of the org its real describe depends on. */
  private get asTheReal(): RealDescribesOptions {
    return { functions: { personAccounts: this.personAccounts } };
  }

  /** Its describe of an object, as the platform answers it. */
  describe(object: string): { name: string; fields: Field[] } {
    const fields = this.fields[object];
    if (!fields) throw new Error(`NOT_FOUND: The requested resource does not exist: ${object}`);
    return {
      name: object,
      fields: [
        fixed(text('Id', { type: 'id', nillable: false, idLookup: true })),
        ...DATES.map((name) => fixed(text(name, { type: 'datetime', nillable: false }))),
        ...fields.map((field) => ({ idLookup: false, externalId: false, ...field })),
      ],
    };
  }

  /** The same, as a write reads it. */
  writeFields(object: string): TargetWriteFields {
    return targetWriteFieldsOf(this.describe(object));
  }

  /** Take a field from an object, as an org whose user may not see it. */
  hide(object: string, field: string): this {
    this.fields[object] = this.fields[object].filter(({ name }) => name !== field);
    return this;
  }

  /** Give an object a text field, as an org whose configuration adds it. */
  show(object: string, field: string): this {
    this.fields[object] = [...this.fields[object], text(field)];
    return this;
  }

  /** The records of an object, each with its id. */
  all(object: string): Array<OrgRow & { Id: string }> {
    return [...this.held]
      .filter(([, row]) => row.object === object)
      .map(([Id, row]) => ({ ...row, Id }));
  }

  /** The one record of an object whose field holds a value. */
  one(object: string, field: string, value: unknown): OrgRow & { Id: string } {
    const found = this.all(object).filter((row) => row[field] === value);
    if (found.length !== 1) {
      throw new Error(`${found.length} ${object} records hold ${field} = ${String(value)}`);
    }
    return found[0];
  }

  /** A record the org holds before the run, as an insert of it leaves it; its id. */
  hold(object: string, record: OrgRow, id = this.idFor(object)): string {
    const dates = { CreatedDate: this.now, LastModifiedDate: this.now };
    this.held.set(id, { ...dates, ...record, object });
    if (this.personAccounts && object === 'Contact') {
      Object.assign(this.held.get(id) as OrgRow, { IsPersonAccount: false });
    }
    if (this.personAccounts && object === 'Account') this.writeItsContact(id, record);
    return id;
  }

  /** The records of an object the run sent in a write of `operation`. */
  sentOf(operation: OrgWrite['operation'], object: string): OrgRow[] {
    return this.sent
      .filter((write) => write.operation === operation && write.object === object)
      .flatMap((write) => write.records);
  }

  readonly insert = async (object: string, records: OrgRow[]): Promise<OperationOutcome[]> => {
    this.sent.push({ operation: 'insert', object, records: records.map((row) => ({ ...row })) });
    return records.map((record) => this.create(object, record));
  };

  readonly update = async (object: string, records: OrgRow[]): Promise<OperationOutcome[]> => {
    this.sent.push({ operation: 'update', object, records: records.map((row) => ({ ...row })) });
    return records.map((record) => this.change(object, String(record.Id), record));
  };

  readonly upsert = async (
    object: string,
    key: string,
    records: OrgRow[],
  ): Promise<OperationOutcome[]> => {
    this.sent.push({ operation: 'upsert', object, records: records.map((row) => ({ ...row })) });
    return records.map((record) => {
      const found = this.all(object).find((row) =>
        key === 'Id' ? sameId(row.Id, record.Id) : filled(row[key]) && row[key] === record[key],
      );
      if (found) return { ...this.change(object, found.Id, record), created: false };
      const outcome = this.create(object, record);
      return outcome.success ? { ...outcome, created: true } : outcome;
    });
  };

  readonly delete = async (object: string, ids: string[]): Promise<OperationOutcome[]> => {
    this.sent.push({ operation: 'delete', object, records: ids.map((Id) => ({ Id })) });
    return ids.map((id): OperationOutcome => {
      const row = this.held.get(id);
      if (!row) return { success: false, errors: ['ENTITY_IS_DELETED: entity is deleted'] };
      if (object === 'Contact' && row.IsPersonAccount === true) {
        return { success: false, errors: [PERSON_CONTACT_STAYS] };
      }
      if (object === 'Account' && typeof row.PersonContactId === 'string') {
        this.held.delete(row.PersonContactId);
      }
      this.held.delete(id);
      return { id, success: true, errors: [] };
    });
  };

  /**
   * The rows a statement returns: `SELECT … FROM … WHERE …`, its conditions
   * joined by AND, each an equality, a `!= null`, a `>` or an `IN` list, and
   * `ORDER BY Id LIMIT n`. A lookup may be asked of the contacts of person
   * accounts, by a subquery, or, over contacts, by its relationship.
   */
  readonly query = async (soql: string): Promise<OrgRow[]> => {
    this.asked.push(soql);
    const read = /^SELECT (.+?) FROM (\w+)(?: WHERE (.+?))?(?: ORDER BY Id LIMIT (\d+))?$/.exec(
      soql,
    );
    if (!read) throw new Error(`MALFORMED_QUERY: ${soql}`);
    const [, columns, object, asked = '', limit] = read;
    if (asked.includes(`(SELECT Id FROM ${object} `)) {
      throw new Error(
        'MALFORMED_QUERY: The inner and outer selects should not be on the same type',
      );
    }
    const persons = this.all('Contact')
      .filter((row) => row.IsPersonAccount === true)
      .map(({ Id }) => `'${Id}'`);
    const ofThem = `IN (${persons.join(', ') || 'null'})`;
    const where = asked
      .replace('IN (SELECT Id FROM Contact WHERE IsPersonAccount = true)', ofThem)
      .replace(/(\w+)__r\.IsPersonAccount = true/, `$1__c ${ofThem}`)
      .replace(/(\w+)\.IsPersonAccount = true/, `$1Id ${ofThem}`);
    const fields = (this.fields[object] ?? []).map(({ name }) => name);
    const known = new Set(['Id', ...DATES, ...fields]);
    const names = columns.split(', ');
    const conditions = where === '' ? [] : where.split(' AND ');
    const noSuchColumn = (name: string, entity: string): Error =>
      new Error(`INVALID_FIELD: No such column '${name}' on entity '${entity}'.`);
    for (const name of [...names, ...conditions.map((one) => one.split(' ')[0])]) {
      if (!known.has(name)) throw noSuchColumn(name, object);
    }
    if (
      /(?: FROM Contact WHERE |\.)IsPersonAccount = true/.test(asked) &&
      !this.fields.Contact.some(({ name }) => name === 'IsPersonAccount')
    ) {
      throw noSuchColumn('IsPersonAccount', 'Contact');
    }
    const refused = readAsTheOrg(soql, this.asTheReal, ASKED_BY);
    if (refused) throw refused;
    return this.all(object)
      .filter((row) => conditions.every((one) => holds(row, one)))
      .sort((a, b) => (limit === undefined ? 0 : a.Id < b.Id ? -1 : 1))
      .slice(0, limit === undefined ? undefined : Number(limit))
      .map((row) => Object.fromEntries(names.map((name) => [name, row[name] ?? null])));
  };

  /** An id of the org's own, which no other org holds. */
  private idFor(object: string): string {
    return `${PREFIX[object] ?? 'a99'}TGT00000${this.next++}0AAA`;
  }

  private create(object: string, record: OrgRow): OperationOutcome {
    const refused = this.refusal(object, record, 'createable');
    if (refused) return refused;
    const real = writeAsTheOrg(object, 'create', record, this.asTheReal, ASKED_BY);
    if (real) return refusal(`${real.statusCode}: ${real.message}`, ...real.fields);
    if (object === 'Account' && !filled(record.Name) && !filled(record.LastName)) {
      return refusal('REQUIRED_FIELD_MISSING: Required fields are missing: [Name]', 'Name');
    }
    if (object === 'Contact' && typeof record.AccountId === 'string') {
      const account = this.find('Account', record.AccountId);
      if (account?.row.IsPersonAccount === true) return refusal(NOT_A_PERSON_ACCOUNT);
    }
    return { id: this.hold(object, record), success: true, errors: [] };
  }

  private change(object: string, id: string, record: OrgRow): OperationOutcome {
    const found = this.find(object, id);
    if (!found) return refusal('ENTITY_IS_DELETED: entity is deleted');
    const fields = { ...record };
    delete fields.Id;
    const refused = this.refusal(object, fields, 'updateable');
    if (refused) return refused;
    const real = writeAsTheOrg(object, 'update', fields, this.asTheReal, ASKED_BY);
    if (real) return refusal(`${real.statusCode}: ${real.message}`, ...real.fields);
    const dated = { LastModifiedDate: this.now };
    Object.assign(found.row, fields, dated);
    if (object === 'Account' && typeof found.row.PersonContactId === 'string') {
      const contact = this.held.get(found.row.PersonContactId) ?? {};
      Object.assign(contact, contactValues(fields), dated);
    }
    if (object === 'Contact' && found.row.IsPersonAccount === true) {
      const account = this.held.get(String(found.row.AccountId)) ?? {};
      Object.assign(account, accountValues(fields), dated);
    }
    return { id: found.id, success: true, errors: [] };
  }

  /** The contact the org writes with a person account, and the account's fields that say so. */
  private writeItsContact(id: string, record: OrgRow): void {
    const account = this.held.get(id) as OrgRow;
    if (!filled(record.LastName)) {
      Object.assign(account, { IsPersonAccount: false, PersonContactId: null });
      return;
    }
    const contact = this.idFor('Contact');
    this.held.set(contact, {
      ...contactValues(record),
      CreatedDate: this.now,
      LastModifiedDate: this.now,
      object: 'Contact',
      AccountId: id,
      IsPersonAccount: true,
    });
    Object.assign(account, { IsPersonAccount: true, PersonContactId: contact });
  }

  private find(object: string, id: string): { id: string; row: OrgRow } | undefined {
    for (const [held, row] of this.held) {
      if (row.object === object && sameId(held, id)) return { id: held, row };
    }
    return undefined;
  }

  private refusal(
    object: string,
    record: OrgRow,
    access: 'createable' | 'updateable',
  ): OperationOutcome | undefined {
    for (const [name, value] of Object.entries(record)) {
      const field = this.fields[object]?.find((one) => one.name === name);
      if (!field?.[access]) {
        if (name === 'Id') continue;
        return refusal(
          `INVALID_FIELD_FOR_INSERT_UPDATE: Unable to create/update fields: ${name}`,
          name,
        );
      }
      if (field.type !== 'reference' || !filled(value)) continue;
      if (!(field.referenceTo ?? []).some((to) => this.find(to, String(value)))) {
        return refusal('INVALID_CROSS_REFERENCE_KEY: invalid cross reference id', name);
      }
    }
    return undefined;
  }
}

/** Of an account's values, those its contact holds, under the contact's names. */
function contactValues(account: OrgRow): OrgRow {
  return Object.fromEntries(
    Object.entries(account).flatMap(([name, value]) => {
      const held = contactFieldHeldIn(name);
      return held === undefined || name === 'PersonContactId' ? [] : [[held, value]];
    }),
  );
}

/** Of a contact's values, those its person account holds, under the account's names. */
function accountValues(contact: OrgRow): OrgRow {
  return Object.fromEntries(
    Object.entries(contact).flatMap(([name, value]) => {
      const held = personAccountFieldOf(name);
      return held === undefined ? [] : [[held, value]];
    }),
  );
}

/** A refusal as the writers hand it over: `CODE: message`, and the fields it names. */
function refusal(said: string, ...fields: string[]): OperationOutcome {
  const at = said.indexOf(': ');
  const detail = { statusCode: said.slice(0, at), message: said.slice(at + 2) };
  return {
    success: false,
    errors: [said],
    ...(fields.length > 0 ? { errorDetails: [{ ...detail, fields }] } : {}),
  };
}

/** Whether a row answers one condition of a statement. */
function holds(row: OrgRow, condition: string): boolean {
  const [, name, operator, value] = /^(\w+) (=|!=|IN|>) (.+)$/.exec(condition) ?? [];
  if (name === undefined) throw new Error(`MALFORMED_QUERY: ${condition}`);
  const held = row[name] ?? null;
  if (operator === '>') return String(held) > value.slice(1, -1);
  const values = value
    .replace(/^\(|\)$/g, '')
    .split(', ')
    .map((one) => (one.startsWith("'") ? one.slice(1, -1) : (JSON.parse(one) as unknown)));
  const matches = values.some(
    (one) =>
      held === one ||
      (/^\w{15,18}$/.test(String(one)) && sameId(held, one)) ||
      (typeof held === 'string' && String(one).toLowerCase() === held.toLowerCase()),
  );
  return operator === '!=' ? !matches : matches;
}

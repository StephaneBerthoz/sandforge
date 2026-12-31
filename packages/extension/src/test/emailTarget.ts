/**
 * A target org that takes emails and their relations as a real one does.
 *
 * It refuses a record whose email, or an email whose recipients, hold what is
 * no address. As it takes an email it writes a relation to each address the
 * email carries, by address alone, and looks nobody up. A relation sent for an
 * email already in ties the relation of its address to the record it names; one
 * of an address the email ties already is added beside, whoever that one is of.
 * A relation that gives no address goes by the one of the record it names. It
 * takes no address the email does not hold: a relation of such a one has every
 * relation of its call refused with it, in the words of `refusesWith`, or,
 * giving none for a record without an address, for the name of that record.
 *
 * It writes the tasks of an email itself: one with an email related to
 * anything but a case, whose copy may then not name another; and, as a call
 * ties an email to contacts or leads, it deletes the task the email names and
 * writes one a person, the email naming the first.
 *
 * It takes an email on a case with the task it names, whether it holds that
 * task or not: see `beyondDelete`. Refusing some emails of a call and taking
 * the others, it writes the task of each it takes again, whoever wrote the
 * one it names; asked to take all of a call or none, it undoes the call.
 *
 * An email holds its sender twice: the target writes in `ValidatedFromAddress`,
 * a restricted picklist of the addresses its users may send from, the
 * `FromAddress` it takes, in the list or not. Sent another one in it, it
 * refuses the email: outside of its list as any picklist, and in the list for
 * the two senders it then has.
 *
 * Lives under `src/test/`: a helper, not a suite.
 */

import { selectRows, type FakeRow } from './fakeSoql.js';

/** What an insert answers of a row. */
export interface Inserted {
  id: string;
  success: boolean;
  errors: string[];
  errorDetails?: Array<{ statusCode: string; message: string; fields: string[] }>;
}

/** The fields of an email that hold addresses, and the kind of relation each makes. */
const ADDRESSES = ['FromAddress', 'ToAddress', 'CcAddress', 'BccAddress'] as const;

/** The fields of other objects that hold one address. */
const EMAIL_FIELDS: Readonly<Record<string, readonly string[]>> = {
  Contact: ['Email'],
  Lead: ['Email'],
  Case: ['SuppliedEmail'],
  EmailMessage: ADDRESSES,
};

/** The address the target's users may send from, as the source's do. */
export const OWN_SENDER = 'help@example.com';

/** An address, after the name of whoever has it or alone. */
const ADDRESS = /^(?:[^<>@]*<)?[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+>?$/;

const PREFIXES: Readonly<Record<string, string>> = {
  Account: '001',
  Contact: '003',
  Lead: '00Q',
  Case: '500',
  Task: '00T',
  EmailMessage: '02s',
  EmailMessageRelation: '0CZ',
};

/** The user the runs write as: the tasks the target writes for them are theirs too. */
export const RUN_USER = '005TGT000000001AAA';

/** The instant a record is made, as the API writes one. */
const now = (): string => new Date().toISOString().replace('Z', '+0000');

const lastModified = (at: string) => ({ LastModifiedDate: at, LastModifiedById: RUN_USER });

/** What dates a task or an email the runs' user makes, which nobody has written to since. */
export const madeAt = (at: string) => ({
  CreatedDate: at,
  CreatedById: RUN_USER,
  ...lastModified(at),
});

const addressesIn = (value: unknown): string[] =>
  typeof value === 'string'
    ? value
        .split(';')
        .map((address) => address.trim())
        .filter((address) => address !== '')
    : [];

const isAWho = (id: unknown): id is string => typeof id === 'string' && /^(003|00Q)/.test(id);

const said = (value: unknown): string =>
  typeof value === 'string' ? value.trim().toLowerCase() : '';

/** The two refusals of an address an email already saved does not hold, seen on a real org. */
const NO_NEW_ADDRESS = {
  operation: { statusCode: 'INVALID_OPERATION', message: 'operation is not allowed', names: false },
  draft: {
    statusCode: 'INSUFFICIENT_ACCESS_OR_READONLY',
    message: 'Can only be updated in the draft state',
    names: true,
  },
} as const;

/** What no update of a task or of an email sets. */
const SET_AT_CREATION = ['TaskSubtype', 'ActivityId'];

export class EmailTarget {
  /** What the target holds, by object. */
  readonly tables: Record<string, FakeRow[]> = {
    Contact: [],
    Lead: [],
    EmailMessage: [],
    EmailMessageRelation: [],
    Task: [],
  };
  /** The tasks the target deleted itself, as it tied their email. */
  readonly deleted: FakeRow[] = [];
  /** The tasks a run deleted. */
  readonly removed: FakeRow[] = [];
  /** What each object was sent, in order. */
  readonly sent: Record<string, Array<Record<string, unknown>>> = {};
  /** What each object was updated with, in order. */
  readonly updated: Record<string, Array<Record<string, unknown>>> = {};
  /** The objects sent, in the order of their first row. */
  readonly order: string[] = [];
  /** Whether it writes the task of an email again as it ties it to a user, as it does for a contact. */
  rewritesForUsers = false;
  /** What it answers a call that would have a saved email take an address: a real org says either. */
  refusesWith: keyof typeof NO_NEW_ADDRESS = 'operation';
  /** The addresses of an email its user is not shown: a read that asks for one is refused whole. */
  hidden: readonly string[] = [];
  /** A validation rule on emails: what it says of one it refuses, and of which field. */
  rule: (email: Readonly<Record<string, unknown>>) => { message: string; field?: string } | void =
    () => undefined;
  /** The addresses its users may send from: the values its `ValidatedFromAddress` lists. */
  readonly senders: readonly string[] = [OWN_SENDER];
  private issued = 0;

  query(soql: string): FakeRow[] {
    const asked = /^SELECT (.+) FROM EmailMessage /.exec(soql)?.[1].split(', ') ?? [];
    const hidden = asked.find((field) => this.hidden.includes(field));
    if (hidden) throw new Error(`No such column '${hidden}' on entity 'EmailMessage'`);
    if (!/ AND IsDeleted = false$/.test(soql)) return selectRows(this.tables, soql);
    // Read through the recycle bin, kept to the live rows: all it holds here are.
    return selectRows(
      this.tables,
      soql.replace(/ WHERE \((.+)\) AND IsDeleted = false$/, ' WHERE $1'),
    );
  }

  insert(objectApiName: string, rows: readonly Record<string, unknown>[]): Inserted[] {
    if (rows.length > 0 && !this.order.includes(objectApiName)) this.order.push(objectApiName);
    (this.sent[objectApiName] ??= []).push(...rows.map((row) => ({ ...row })));
    if (objectApiName !== 'EmailMessageRelation') {
      const answers = rows.map((row) => this.add(objectApiName, row));
      if (objectApiName === 'EmailMessage' && answers.some(({ success }) => !success)) {
        this.writeTasksAgain(answers.filter(({ success }) => success).map(({ id }) => id));
      }
      return answers;
    }
    const refused = this.refusedTogether(rows);
    if (refused) return rows.map(() => refused);
    const answers = rows.map((row) => this.insertRelation(row));
    this.writeTasksOfTheTied(rows.filter((_, i) => answers[i].success));
    return answers;
  }

  /** An insert that takes every row or none: one refused undoes the others, and each says which it is. */
  insertTogether(objectApiName: string, rows: readonly Record<string, unknown>[]): Inserted[] {
    const before = structuredClone(this.tables);
    const deleted = this.deleted.length;
    const answers = this.insert(objectApiName, rows);
    if (answers.every(({ success }) => success)) return answers;
    for (const [object, held] of Object.entries(this.tables)) {
      held.splice(0, held.length, ...(before[object] ?? []));
    }
    this.deleted.length = deleted;
    const [statusCode, message] = [
      'ALL_OR_NONE_OPERATION_ROLLED_BACK',
      'Record rolled back because not all records were valid and the request was using AllOrNone header',
    ];
    const undone: Inserted = {
      id: '',
      success: false,
      errors: [`${statusCode}: ${message}`],
      errorDetails: [{ statusCode, message, fields: [] }],
    };
    return answers.map((answer) => (answer.success ? undone : answer));
  }

  /** An update as the API answers it: a task keeps the subtype it was made with. */
  update(objectApiName: string, rows: readonly Record<string, unknown>[]): Inserted[] {
    (this.updated[objectApiName] ??= []).push(...rows.map((row) => ({ ...row })));
    return rows.map(({ Id: id, ...fields }) => {
      const held = this.tables[objectApiName]?.find((each) => each['Id'] === id);
      const refused = (statusCode: string, message: string, named: string[] = []): Inserted => ({
        id: String(id),
        success: false,
        errors: [`${statusCode}: ${message}`],
        errorDetails: [{ statusCode, message, fields: named }],
      });
      if (!held) return refused('ENTITY_IS_DELETED', 'entity is deleted');
      const fixed = SET_AT_CREATION.filter((field) => field in fields);
      if (fixed.length > 0) {
        return refused('INVALID_FIELD_FOR_INSERT_UPDATE', 'Unable to create/update fields', fixed);
      }
      Object.assign(held, fields, lastModified(now()));
      return { id: String(id), success: true, errors: [] };
    });
  }

  /** What every relation of a call is answered, when the email of one does not hold the address it goes by. */
  private refusedTogether(rows: readonly Record<string, unknown>[]): Inserted | undefined {
    for (const row of rows) {
      const named = this.named(row);
      const email = this.tables['EmailMessage'].some(({ Id }) => Id === row['EmailMessageId']);
      if (!named || !email || this.ofItsAddress(row).length > 0) continue;
      const field = String(row['RelationType']);
      const unnamed = this.addressOf(row) === '';
      const { statusCode, message, names } = unnamed
        ? {
            statusCode: 'INVALID_EMAIL_ADDRESS',
            message: `${named['LastName']} does not have an accessible email address.`,
            names: true,
          }
        : NO_NEW_ADDRESS[this.refusesWith];
      const fields = names ? [field] : [];
      return {
        id: '',
        success: false,
        errors: [`${statusCode}: ${message}${names ? ` [${field}]` : ''}`],
        errorDetails: [{ statusCode, message, fields }],
      };
    }
    return undefined;
  }

  /** The record a relation names, where the target holds it. */
  private named(row: Readonly<Record<string, unknown>>): FakeRow | undefined {
    return Object.values(this.tables)
      .flat()
      .find((each) => each['Id'] === row['RelationId']);
  }

  /** The address a relation goes by: its own, or, giving none, that of the record it names. */
  private addressOf(row: Readonly<Record<string, unknown>>): string {
    return said(row['RelationAddress']) || said(this.named(row)?.['Email']);
  }

  /** The relations the email of `row` holds of its address, as the same recipient; none of a row without one. */
  private ofItsAddress(row: Readonly<Record<string, unknown>>): FakeRow[] {
    const address = this.addressOf(row);
    if (address === '') return [];
    return this.tables['EmailMessageRelation'].filter(
      (each) =>
        each['EmailMessageId'] === row['EmailMessageId'] &&
        each['RelationType'] === row['RelationType'] &&
        said(each['RelationAddress']) === address,
    );
  }

  /**
   * The emails nobody can delete any more, by subject: each names a task the
   * target does not hold, which it took without a word as it was inserted.
   */
  beyondDelete(): string[] {
    const tasks = new Set(
      [...this.tables['Task'], ...this.deleted, ...this.removed].map((task) => task['Id']),
    );
    return this.tables['EmailMessage']
      .filter((email) => email['ActivityId'] && !tasks.has(email['ActivityId']))
      .map((email) => String(email['Subject']));
  }

  /** A delete of tasks as the API answers it. */
  remove(ids: readonly string[]): Inserted[] {
    return ids.map((id) => {
      const at = this.tables['Task'].findIndex((task) => task['Id'] === id);
      if (at < 0) return { id, success: false, errors: ['ENTITY_IS_DELETED: entity is deleted'] };
      this.removed.push(...this.tables['Task'].splice(at, 1));
      return { id, success: true, errors: [] };
    });
  }

  /** The relations the target ties to a record, as `ToAddress 003…`. */
  tied(): string[] {
    return this.tables['EmailMessageRelation']
      .filter((relation) => relation['RelationId'])
      .map((relation) => `${relation['RelationType']} ${relation['RelationId']}`)
      .sort();
  }

  /** The tasks the target holds, as `Subject WhoId`, in the order they were made. */
  tasks(): string[] {
    return this.tables['Task'].map((task) => `${task['Subject']} ${task['WhoId'] ?? 'nobody'}`);
  }

  protected add(objectApiName: string, row: Readonly<Record<string, unknown>>): Inserted {
    const refusals = (EMAIL_FIELDS[objectApiName] ?? []).flatMap((field) =>
      addressesIn(row[field])
        .filter((address) => !ADDRESS.test(address))
        .map((address) => ({ field, message: `${address} is not a valid email address.` })),
    );
    if (refusals.length > 0) {
      const statusCode = 'INVALID_EMAIL_ADDRESS';
      return {
        id: '',
        success: false,
        errors: refusals.map(({ field, message }) => `${statusCode}: ${message} [${field}]`),
        errorDetails: refusals.map(({ field, message }) => ({
          statusCode,
          message,
          fields: [field],
        })),
      };
    }
    const twice = objectApiName === 'EmailMessage' ? this.secondSender(row) : undefined;
    if (twice) return twice;
    const ruled = objectApiName === 'EmailMessage' ? this.rule(row) : undefined;
    if (ruled) {
      const [statusCode, message] = ['FIELD_CUSTOM_VALIDATION_EXCEPTION', ruled.message];
      return {
        id: '',
        success: false,
        errors: [`${statusCode}: ${message}`],
        errorDetails: [{ statusCode, message, fields: ruled.field ? [ruled.field] : [] }],
      };
    }
    const id = this.idFor(objectApiName);
    const record: FakeRow = { Id: id };
    const onAnotherRecord =
      objectApiName === 'EmailMessage' &&
      typeof row['RelatedToId'] === 'string' &&
      !row['RelatedToId'].startsWith(PREFIXES['Case']) &&
      !row['ParentId'];
    if (onAnotherRecord && row['ActivityId']) {
      const [statusCode, message] = [
        'INSUFFICIENT_ACCESS_OR_READONLY',
        'you cannot modify this field',
      ];
      return {
        id: '',
        success: false,
        errors: [`${statusCode}: ${message}`],
        errorDetails: [{ statusCode, message, fields: ['ActivityId'] }],
      };
    }
    for (const [field, value] of Object.entries(row)) {
      if (['string', 'number', 'boolean'].includes(typeof value)) {
        record[field] = value as string | number | boolean;
      }
    }
    (this.tables[objectApiName] ??= []).push(record);
    if (objectApiName === 'EmailMessage') {
      if (said(row['FromAddress']) !== '') record['ValidatedFromAddress'] = record['FromAddress'];
      for (const field of ADDRESSES) {
        for (const address of addressesIn(row[field])) this.relate(id, field, address, null);
      }
      if (onAnotherRecord) record['ActivityId'] = this.taskOf(record, null);
    }
    if (['Task', 'EmailMessage'].includes(objectApiName)) {
      Object.assign(record, madeAt(now()));
    }
    return { id, success: true, errors: [] };
  }

  /** What an email whose `ValidatedFromAddress` is not its `FromAddress` is answered. */
  private secondSender(row: Readonly<Record<string, unknown>>): Inserted | undefined {
    const validated = said(row['ValidatedFromAddress']);
    if (validated === '' || validated === said(row['FromAddress'])) return undefined;
    const field = 'ValidatedFromAddress';
    const [statusCode, message, fields] = this.senders.map(said).includes(validated)
      ? ['UNKNOWN_EXCEPTION', "An email can't have more than 1 sender.", []]
      : [
          'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST',
          `bad value for restricted picklist field: ${validated}`,
          [field],
        ];
    return {
      id: '',
      success: false,
      errors: [`${statusCode}: ${message}`],
      errorDetails: [{ statusCode, message, fields: [...fields] }],
    };
  }

  private insertRelation(row: Readonly<Record<string, unknown>>): Inserted {
    const refused = (why: string): Inserted => ({ id: '', success: false, errors: [why] });
    const email = this.tables['EmailMessage'].find((each) => each['Id'] === row['EmailMessageId']);
    if (!email) return refused('INVALID_CROSS_REFERENCE_KEY: invalid cross reference id');
    const named = row['RelationId'];
    if (typeof named !== 'string' || named === '') {
      return refused('INVALID_OPERATION: operation is not allowed');
    }
    if (!this.named(row)) {
      return refused('INVALID_CROSS_REFERENCE_KEY: invalid cross reference id');
    }
    const ofIt = this.ofItsAddress(row);
    const free = ofIt.find((each) => !each['RelationId']);
    if (!free) {
      const address = String(ofIt[0]['RelationAddress']);
      const id = this.relate(String(email['Id']), String(row['RelationType']), address, named);
      return { id, success: true, errors: [] };
    }
    Object.assign(free, { RelationId: named, SystemModstamp: now() });
    return { id: String(free['Id']), success: true, errors: [] };
  }

  /** The tasks the platform writes again for the emails these relations tie. */
  private writeTasksOfTheTied(relations: readonly Readonly<Record<string, unknown>>[]): void {
    const people = new Map<unknown, Set<string | null>>();
    for (const { EmailMessageId: email, RelationId: who } of relations) {
      if (!isAWho(who) && !this.rewritesForUsers) continue;
      people.set(email, (people.get(email) ?? new Set()).add(isAWho(who) ? who : null));
    }
    for (const [id, whos] of people) {
      if (whos.size > 1) whos.delete(null);
      const email = this.tables['EmailMessage'].find((each) => each['Id'] === id);
      if (!email) continue;
      const named = this.tables['Task'].findIndex((task) => task['Id'] === email['ActivityId']);
      if (named >= 0) this.deleted.push(...this.tables['Task'].splice(named, 1));
      const made = [...whos].map((who) => this.taskOf(email, who));
      email['ActivityId'] = made[0];
    }
  }

  /** The task each of these emails names, deleted, and one of the platform's in its place. */
  private writeTasksAgain(emails: readonly string[]): void {
    for (const email of this.tables['EmailMessage']) {
      const at = this.tables['Task'].findIndex((task) => task['Id'] === email['ActivityId']);
      if (at < 0 || !emails.includes(String(email['Id']))) continue;
      this.deleted.push(...this.tables['Task'].splice(at, 1));
      email['ActivityId'] = this.taskOf(email, null);
    }
  }

  /** The task the platform writes for an email, filled in from it. */
  private taskOf(email: Readonly<FakeRow>, who: string | null): string {
    const id = this.idFor('Task');
    this.tables['Task'].push({
      Id: id,
      TaskSubtype: 'Email',
      WhoId: who,
      WhatId: email['RelatedToId'] ?? email['ParentId'] ?? null,
      Subject: `Email: ${email['Subject'] ?? ''}`,
      Description: `To: ${email['ToAddress'] ?? ''}\nCC: ${email['CcAddress'] ?? ''}`,
      Status: 'Completed',
      Priority: 'Normal',
      ActivityDate: now().slice(0, 10),
      ...madeAt(now()),
    });
    return id;
  }

  private relate(email: string, type: string, address: string, named: string | null): string {
    const id = this.idFor('EmailMessageRelation');
    this.tables['EmailMessageRelation'].push({
      Id: id,
      EmailMessageId: email,
      RelationType: type,
      RelationAddress: address,
      RelationId: named,
      CreatedDate: now(),
      SystemModstamp: now(),
    });
    return id;
  }

  private idFor(objectApiName: string): string {
    this.issued++;
    return `${PREFIXES[objectApiName] ?? 'a00'}TGT${String(this.issued).padStart(9, '0')}AAA`;
  }
}

/**
 * {@link EmailTarget} with a validation rule on emails that wants an address
 * to end in two to four letters: `.invalid` is refused, `.test` goes in.
 */
export class RefusingInvalid extends EmailTarget {
  protected override add(objectApiName: string, row: Readonly<Record<string, unknown>>): Inserted {
    const field = ADDRESSES.find((each) => /\.invalid\b/i.test(String(row[each] ?? '')));
    if (objectApiName !== 'EmailMessage' || !field) return super.add(objectApiName, row);
    const [statusCode, message] = ['FIELD_CUSTOM_VALIDATION_EXCEPTION', 'Not an address'];
    return {
      id: '',
      success: false,
      errors: [`${statusCode}: ${message}`],
      errorDetails: [{ statusCode, message, fields: [field] }],
    };
  }
}

/**
 * {@link EmailTarget} with restricted picklists, as `Object.Field`: a value
 * none of its list holds is refused; and with fields it takes no record of an
 * object without.
 */
export class RestrictedLists extends EmailTarget {
  constructor(
    private readonly lists: Readonly<Record<string, readonly string[]>>,
    private readonly required: readonly string[] = [],
  ) {
    super();
  }

  protected override add(objectApiName: string, row: Readonly<Record<string, unknown>>): Inserted {
    const refused = (statusCode: string, message: string, fields: string[]): Inserted => ({
      id: '',
      success: false,
      errors: [`${statusCode}: ${message}`],
      errorDetails: [{ statusCode, message, fields }],
    });
    const missing = this.required
      .map((name) => name.split('.'))
      .filter(([object, field]) => object === objectApiName && !row[field])
      .map(([, field]) => field);
    if (missing.length > 0) {
      const message = `Required fields are missing: [${missing.join(', ')}]`;
      return refused('REQUIRED_FIELD_MISSING', message, missing);
    }
    for (const [name, values] of Object.entries(this.lists)) {
      const [object, field] = name.split('.');
      const value = row[field];
      if (object !== objectApiName || typeof value !== 'string' || values.includes(value)) continue;
      // One field at a time, whatever the record holds beside it.
      return refused(
        'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST',
        `${field}: bad value for restricted picklist field: ${value}`,
        [field],
      );
    }
    return super.add(objectApiName, row);
  }
}

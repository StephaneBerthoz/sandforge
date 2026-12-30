/**
 * The memory org of a rewind's tests (`rewindTestOrg.ts`), with emails: it
 * writes the relations and the tasks of an email itself, as Salesforce does.
 *
 * As it takes an email it writes a relation to each of its addresses, and
 * refuses a second one by address alone. A relation that names a contact ties
 * the one of its address, or, that one being somebody's, is added beside it;
 * for one of an address the email does not list, every relation of its call is
 * refused. An email on no case is given a task with it, and may name none. As relations tie an email to its contacts, it
 * deletes the task the email names, and writes one a contact, the email naming
 * one of them. An email deleted takes the task it names along, as every memory org has it.
 *
 * Lives under `src/test/`: a helper, not a suite. A test file that takes a
 * checkpoint of it mocks what `rewindTestOrg.ts` says.
 */

import {
  CHILDREN,
  COLLEAGUE,
  FIELDS,
  STAMP_FIELDS,
  contact,
  id,
  opportunity,
  writable,
  RewindTestOrg,
  type Taken,
} from './rewindTestOrg.js';
import { MEMORY_ORG_USER, type MemoryRow } from './memoryRemovalOrg.js';

export const EMAIL = 'EmailMessage';
export const RELATION = 'EmailMessageRelation';
export const kase = (n: number): string => id('500', n);
export const email = (n: number): string => id('02s', n);
export const relation = (n: number): string => id('0CZ', n);
export const task = (n: number): string => id('00T', n);
const lookup = (name: string, to: string[], extra: Record<string, unknown> = {}) =>
  writable(name, 'reference', { referenceTo: to, ...extra });

/** The fields of an email that hold addresses, and the kind of relation each makes. */
const ADDRESSES = ['FromAddress', 'ToAddress', 'CcAddress', 'BccAddress'];

type Row = Record<string, unknown>;
type Answers = Array<{ id?: string; success: boolean; errors?: unknown[] }>;

/** Writes the relations and the tasks of its emails as Salesforce does. */
export class EmailOrg extends RewindTestOrg {
  /** The tasks it deleted itself, as it tied their email. */
  readonly lost: string[] = [];
  /** Which of the tasks it writes an email names, as it ties it: the first contact's, or the last's. */
  names: 'first' | 'last' = 'first';
  private platform = 0;

  constructor() {
    super({
      fields: {
        ...FIELDS,
        Case: [...STAMP_FIELDS, writable('Subject')],
        [EMAIL]: [
          ...STAMP_FIELDS,
          writable('Subject'),
          ...ADDRESSES.map((name) => writable(name)),
          // The copy of the sender Salesforce writes itself, a restricted
          // picklist by its describe, which says an update may set it.
          writable('ValidatedFromAddress', 'picklist', { restrictedPicklist: true }),
          lookup('ParentId', ['Case'], { updateable: false }),
          lookup('RelatedToId', ['Case', 'Opportunity']),
          lookup('ActivityId', ['Task'], { updateable: false }),
        ],
        [RELATION]: [
          ...STAMP_FIELDS.filter(({ name }) => !name.startsWith('LastModified')),
          lookup('EmailMessageId', [EMAIL], { updateable: false }),
          lookup('RelationId', ['Contact', 'User']),
          writable('RelationType', 'string', { updateable: false }),
          writable('RelationAddress', 'string', { updateable: false }),
        ],
        Task: [
          ...STAMP_FIELDS,
          writable('Subject'),
          writable('Description', 'textarea', { filterable: false }),
          writable('Status'),
          writable('Notes__c'),
          writable('TaskSubtype', 'string', { updateable: false }),
          lookup('WhoId', ['Contact']),
          lookup('WhatId', ['Case', 'Opportunity']),
        ],
      },
      children: {
        ...CHILDREN,
        Case: [
          { childSObject: 'Task', field: 'WhatId', cascadeDelete: true },
          { childSObject: EMAIL, field: 'ParentId', cascadeDelete: true },
        ],
        [EMAIL]: [{ childSObject: RELATION, field: 'EmailMessageId', cascadeDelete: true }],
      },
    });
    this.comesBackOnlyWithParent.add(RELATION);
    this.refuseCreate = (objectApiName, record) => this.refused(objectApiName, record);
  }

  /** What Salesforce answers a copy it does not take. */
  private refused(
    objectApiName: string,
    record: Row,
  ): { statusCode: string; message: string } | undefined {
    if (objectApiName === EMAIL && !onACase(record) && record.ActivityId) {
      return {
        statusCode: 'INSUFFICIENT_ACCESS_OR_READONLY',
        message: 'you cannot modify this field',
      };
    }
    if (objectApiName === RELATION && !record.RelationId) {
      return { statusCode: 'INVALID_OPERATION', message: 'operation is not allowed' };
    }
    return undefined;
  }

  override async create(objectApiName: string, records: Row[]): Promise<unknown> {
    if (objectApiName === RELATION) return this.tie(records);
    const answers = (await super.create(objectApiName, records)) as Answers;
    if (objectApiName !== EMAIL) return answers;
    answers.forEach(({ id: made }, at) => {
      if (made === undefined) return;
      const sent = records[at];
      for (const field of ADDRESSES) {
        for (const address of listed(sent[field])) {
          this.write(RELATION, {
            EmailMessageId: made,
            RelationType: field,
            RelationAddress: address,
            RelationId: null,
          });
        }
      }
      if (!onACase(sent)) this.name(made, this.taskOf(sent, null));
    });
    return answers;
  }

  /** Whether the email of `record` lists its address, among those it was sent to the same way. */
  private listsAddressOf(record: Row): boolean {
    const row = this.all(EMAIL).find((each) => each.Id === record.EmailMessageId);
    return listed(row?.[String(record.RelationType)]).includes(String(record.RelationAddress));
  }

  /** The relations sent: the one of its address is tied, and the tasks of the email written again. */
  private async tie(records: Row[]): Promise<Answers> {
    const kept = records.filter((record) => this.refused(RELATION, record) === undefined);
    if (kept.some((record) => !this.listsAddressOf(record))) {
      return records.map(() => ({
        success: false,
        errors: [{ statusCode: 'INVALID_OPERATION', message: 'operation is not allowed' }],
      }));
    }
    /** The relation each ties, the email's own of its address: none for a second record of one. */
    const ties = new Map<Row, string>();
    for (const record of kept) {
      const own = this.all(RELATION).find(
        (each) =>
          ['EmailMessageId', 'RelationType', 'RelationAddress'].every(
            (field) => each[field] === record[field],
          ) &&
          (!each.RelationId || each.RelationId === record.RelationId) &&
          ![...ties.values()].includes(String(each.Id)),
      );
      if (own) ties.set(record, String(own.Id));
    }
    const answers = (await super.create(
      RELATION,
      records.filter((record) => !ties.has(record)),
    )) as Answers;
    const all = records.map((record): Answers[number] => {
      const own = ties.get(record);
      if (own === undefined) return answers.shift() ?? { success: false };
      this.edit(RELATION, own, { RelationId: record.RelationId }, MEMORY_ORG_USER);
      return { id: own, success: true, errors: [] };
    });
    for (const made of new Set(kept.map((record) => String(record.EmailMessageId)))) {
      const row = this.all(EMAIL).find((each) => each.Id === made);
      if (!row) continue;
      if (typeof row.ActivityId === 'string') {
        this.lost.push(row.ActivityId);
        this.trash('Task', row.ActivityId, MEMORY_ORG_USER);
      }
      const people = kept.filter((record) => record.EmailMessageId === made);
      const tasks = people.map(({ RelationId }) => this.taskOf(row, String(RelationId)));
      this.name(made, tasks[this.names === 'first' ? 0 : tasks.length - 1]);
    }
    return all;
  }

  /** Whether a deleted email no longer tells which task it named, until it is brought back. */
  hidesTheTaskOfADeletedEmail = false;
  private readonly named = new Map<string, unknown>();

  protected override removed(objectApiName: string, row: MemoryRow): void {
    super.removed(objectApiName, row);
    if (objectApiName !== EMAIL || !this.hidesTheTaskOfADeletedEmail) return;
    this.named.set(row.Id, row.ActivityId);
    row.ActivityId = null;
  }

  protected override undeleted(objectApiName: string, row: MemoryRow): void {
    super.undeleted(objectApiName, row);
    if (!this.named.has(row.Id)) return;
    row.ActivityId = this.named.get(row.Id);
    this.named.delete(row.Id);
  }

  private name(emailId: string, taskId: string): void {
    this.edit(EMAIL, emailId, { ActivityId: taskId }, MEMORY_ORG_USER);
  }

  private taskOf(of: Row, who: string | null): string {
    return this.write('Task', {
      TaskSubtype: 'Email',
      WhoId: who,
      WhatId: of.ParentId ?? of.RelatedToId,
      Subject: `Email: ${String(of.Subject)}`,
      Description: `To: ${String(of.ToAddress)}`,
      Status: 'Completed',
      Notes__c: null,
    });
  }

  private write(objectApiName: string, row: Row): string {
    const prefix = objectApiName === 'Task' ? '00T' : '0CZ';
    const made = `${prefix}P${String(++this.platform).padStart(11, '0')}AAA`;
    this.add(objectApiName, {
      ...row,
      Id: made,
      CreatedById: MEMORY_ORG_USER,
      LastModifiedById: MEMORY_ORG_USER,
    });
    return made;
  }
}

const listed = (addresses: unknown): string[] =>
  String(addresses ?? '')
    .split(';')
    .map((address) => address.trim())
    .filter((address) => address !== '');

const onACase = (record: Row): boolean =>
  [record.ParentId, record.RelatedToId].some((to) => String(to).startsWith('500'));

/** The objects a checkpoint of the emails below holds. */
export const EMAIL_OBJECTS = ['Contact', 'Case', 'Opportunity', 'Task', EMAIL, RELATION];

/** What the email of a test is on, and whom its first addresses are of. */
interface TheEmail {
  /** The record it is on: the case, unless said. */
  on?: string;
  /** How many contacts it is tied to, each of one of its addresses: both, unless said. */
  people?: 0 | 1 | 2;
}

/**
 * An email to two people and to an address that is nobody's, on a case or on
 * an opportunity, with its relations and the task of each contact it is tied
 * to — of nobody, when it is tied to none — with what someone typed on it.
 */
export function anEmail(org: RewindTestOrg, { on = kase(1), people = 2 }: TheEmail = {}): void {
  org.add('Case', { Id: kase(1), Subject: 'A request' });
  org.add('Opportunity', { Id: opportunity(1), Name: 'Deal', AccountId: null });
  for (const n of [1, 2]) {
    org.add('Contact', { Id: contact(n), LastName: `Person ${n}`, AccountId: null });
  }
  for (const n of people === 2 ? [1, 2] : [1]) {
    org.add('Task', {
      Id: task(n),
      TaskSubtype: 'Email',
      WhoId: people === 0 ? null : contact(n),
      WhatId: on,
      Subject: 'Email: Your request',
      Description: `Typed on ${n}`,
      Status: 'Completed',
      Notes__c: `Note ${n}`,
    });
  }
  const addresses = ['one@example.com', 'two@example.com', 'desk@example.com'];
  org.add(EMAIL, {
    Id: email(1),
    Subject: 'Your request',
    ToAddress: addresses.join('; '),
    ParentId: on.startsWith('500') ? on : null,
    RelatedToId: on,
    ActivityId: task(1),
  });
  addresses.forEach((address, at) =>
    org.add(RELATION, {
      Id: relation(at + 1),
      EmailMessageId: email(1),
      RelationType: 'ToAddress',
      RelationAddress: address,
      RelationId: at < people ? contact(at + 1) : null,
    }),
  );
}

/** A colleague sends an email to a contact, on no record: its relation and its task come with it. */
export function sendsAnEmail(org: RewindTestOrg): void {
  const by = { CreatedById: COLLEAGUE, LastModifiedById: COLLEAGUE };
  org.add('Task', {
    ...by,
    Id: task(3),
    TaskSubtype: 'Email',
    WhoId: contact(1),
    WhatId: null,
    Subject: 'Email: Another',
    Status: 'Completed',
  });
  org.add(EMAIL, {
    ...by,
    Id: email(2),
    Subject: 'Another',
    ToAddress: 'one@example.com',
    ParentId: null,
    RelatedToId: null,
    ActivityId: task(3),
  });
  org.add(RELATION, {
    Id: relation(9),
    EmailMessageId: email(2),
    RelationType: 'ToAddress',
    RelationAddress: 'one@example.com',
    RelationId: contact(1),
    CreatedById: COLLEAGUE,
  });
}

/** Delete the records of `objects` as a colleague, then empty them from the recycle bin. */
export function goneForGood(t: Taken, objects: readonly string[]): void {
  const records = objects.flatMap((name) => t.org.all(name).map(({ Id }) => [name, Id] as const));
  for (const [name, recordId] of records) {
    if (t.org.all(name).some(({ Id }) => Id === recordId)) t.org.trash(name, recordId, COLLEAGUE);
  }
  for (const [, recordId] of records) t.org.purge(recordId);
}

/** The org's tasks: whom each is of, what it is on, and what was typed on it. */
export const tasksOf = (org: RewindTestOrg): unknown[][] =>
  org
    .all('Task')
    .map((row) => [row.WhoId, row.WhatId, row.Description, row.Notes__c])
    .sort();

/** The org's relations: the address of each, and whom it is tied to. */
export const relationsOf = (org: RewindTestOrg): unknown[][] =>
  org
    .all(RELATION)
    .map((row) => [row.RelationAddress, row.RelationId])
    .sort();

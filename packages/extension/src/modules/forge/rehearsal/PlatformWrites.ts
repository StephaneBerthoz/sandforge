/**
 * What the platform writes itself with the records a run creates, as a
 * rehearsal keeps it: the direct relation of a contact with its account, the
 * relations of a task and of an event, the relations of an email by its
 * addresses and its tasks, the lines of a quote its opportunity syncs with,
 * the posts it adds to the feed of a case.
 *
 * A run reads them back from its target, links the source's to them and gives
 * them what they lack, and sends the others. A rehearsal, whose rows are in no
 * org as the run's preparation goes, answers those reads from here. Answered
 * with none, it sent the target the direct relation of each contact beside the
 * platform's own: the target refused every one as a duplicate, and the
 * rehearsal announced refused, with a decision to take, rows no run sends. The
 * tasks of the emails, the relations of the tasks, the lines of the quotes and
 * the posts went the same way.
 *
 * Nothing here decides what a run links: its own code does, from these answers.
 */

import { addressesOf } from '../../../core/common/contactPointLists.js';
import { ACCOUNT_FIELD } from '../../../core/common/directRelations.js';
import { EMAIL_RELATION, RELATION_ADDRESS, TIED_TO } from '../../../core/common/emailRelations.js';
import { EMAIL_TASK_FIELD, TASK_SUBTYPE, isAWho } from '../../../core/common/emailTasks.js';
import {
  ACCOUNT_CONTACT_RELATION,
  ACTIVITY_OF_RELATION,
  CONTACT,
  CONTACT_FIELD,
  EMAIL_MESSAGE,
  FEED_ITEM,
  POSTED_UNDER,
  RECORD_CREATED_POST,
  TASK,
  TASK_RELATION,
  emailOnACase,
} from '../../../core/common/platformRecords.js';
import {
  OPPORTUNITY_LINE_OBJECT,
  OPPORTUNITY_OBJECT,
  PAIRED_PRODUCT_FIELD,
  QUOTE_FIELD,
  QUOTE_LINE_OBJECT,
  SYNCED_QUOTE_FIELD,
} from '../stages/SyncedQuoteLines.js';
import type { RehearsedRow, RehearsedUpdate } from './RehearsalWriter.js';
import { comparedAs, meets, type PlainStatement } from './plainStatements.js';

type Row = Record<string, unknown>;

/** The fields of an email that hold addresses: the platform relates each to the email, of that type. */
const ADDRESSES = ['FromAddress', 'ToAddress', 'CcAddress', 'BccAddress'] as const;

/** The lookups of a task and of an event the platform writes a relation of. */
const RELATED_TO = ['WhoId', 'WhatId'] as const;

/** The relations of each activity: of a task, `TaskRelation`. */
const RELATION_OF: Readonly<Record<string, string>> = {
  [TASK]: TASK_RELATION,
  Event: 'EventRelation',
};

/**
 * The posts an org that follows its cases adds to their feed for a record put
 * under one, by its object. None for a task or an event (`ActivityEvent`):
 * a real org that was sent a task of a case posted its creation on the task,
 * and nothing on the case.
 */
const POST_OF: ReadonlyMap<string, { readonly type: string; readonly parent: string }> = new Map(
  Object.entries(POSTED_UNDER)
    .filter(([type]) => type !== 'ActivityEvent')
    .flatMap(([type, records]) =>
      records.map(({ objectApiName, parent }) => [objectApiName, { type, parent }] as const),
    ),
);

/** Who made a record, and who changed it last. */
const WRITERS = ['CreatedById', 'LastModifiedById'] as const;

/** A case, and what the id of one starts with in every org. */
const CASE = 'Case';
const CASE_PREFIX = '500';

const filled = (value: unknown): value is string => typeof value === 'string' && value !== '';
const sameAddress = (a: unknown, b: unknown): boolean =>
  String(a ?? '')
    .trim()
    .toLowerCase() ===
  String(b ?? '')
    .trim()
    .toLowerCase();

/** The dates of a record made now. */
const madeNow = (): Row => {
  const at = new Date().toISOString();
  return { CreatedDate: at, LastModifiedDate: at, SystemModstamp: at };
};

/** The records of one object, found by what a field of theirs holds. */
class RecordsHeld {
  private readonly all = new Set<Row>();
  /** Per field a statement named, the records by the value they hold in it. */
  private readonly by = new Map<string, Map<string, Set<Row>>>();

  get empty(): boolean {
    return this.all.size === 0;
  }

  has(row: Row): boolean {
    return this.all.has(row);
  }

  add(row: Row): Row {
    this.all.add(row);
    for (const [field, records] of this.by) put(records, row, field);
    return row;
  }

  remove(row: Row): void {
    this.all.delete(row);
    for (const [field, records] of this.by) records.get(comparedAs(row[field]))?.delete(row);
  }

  set(row: Row, fields: Row): void {
    this.remove(row);
    this.add(Object.assign(row, fields));
  }

  /** The records by the value `field` holds in each, as {@link comparedAs} compares them. */
  private byValueOf(field: string): Map<string, Set<Row>> {
    let records = this.by.get(field);
    if (!records) {
      records = new Map();
      for (const row of this.all) put(records, row, field);
      this.by.set(field, records);
    }
    return records;
  }

  /** The records a field of holds one of some values, as {@link comparedAs} compares them. */
  holding(field: string, values: Iterable<string>): Row[] {
    const records = this.byValueOf(field);
    return [...values].flatMap((value) => [...(records.get(value) ?? [])]);
  }

  /**
   * The records a statement selects: of those the condition that leaves the
   * fewest does, the ones that meet the others. The direct relations of a list
   * of contacts are found by the contacts: by `IsDirect`, every read of a list
   * went through all the relations there are.
   */
  selected({ conditions }: PlainStatement): Row[] {
    let among: { field: string; oneOf: ReadonlySet<string>; rows: number } | undefined;
    for (const condition of conditions) {
      if (!('oneOf' in condition)) continue;
      const records = this.byValueOf(condition.field);
      let rows = 0;
      for (const value of condition.oneOf) rows += records.get(value)?.size ?? 0;
      if (!among || rows < among.rows) among = { ...condition, rows };
    }
    return (among ? this.holding(among.field, among.oneOf) : [...this.all]).filter((row) =>
      conditions.every((condition) => meets(row, condition)),
    );
  }
}

function put(records: Map<string, Set<Row>>, row: Row, field: string): void {
  const value = comparedAs(row[field]);
  const same = records.get(value);
  if (same) same.add(row);
  else records.set(value, new Set([row]));
}

/** What {@link PlatformWrites} asks of the rehearsal that keeps it. */
export interface PlatformWritesAsk {
  /**
   * What gives the platform's records of an object an id, each its own, told
   * the records each is written with: rows of the run, or the platform's own.
   */
  readonly idsOf: (objectApiName: string) => Promise<(writtenWith: readonly string[]) => string>;
  /** The object of a record the run creates; undefined for any other id. */
  readonly objectOf: (id: string) => string | undefined;
  /** The user the run writes as, whose the records the platform writes with its own are. */
  readonly writesAs: () => Promise<string | undefined>;
  /** Whether the target follows an object in a feed; undefined when it does not say. */
  readonly followsFeed: (objectApiName: string) => Promise<boolean | undefined>;
}

/** What the platform writes with the rows a rehearsal keeps, and how the run's reads of it are answered. */
export class PlatformWrites {
  /**
   * The emails the run creates, each naming the task the platform wrote it,
   * and the other records it adds a post for; under the others, the platform's
   * records alone.
   */
  private readonly held: Readonly<Record<string, RecordsHeld>> = Object.fromEntries(
    [
      ACCOUNT_CONTACT_RELATION,
      ...Object.values(RELATION_OF),
      EMAIL_MESSAGE,
      EMAIL_RELATION,
      TASK,
      QUOTE_LINE_OBJECT,
      FEED_ITEM,
      ...POST_OF.keys(),
    ].map((objectApiName) => [objectApiName, new RecordsHeld()]),
  );
  /** Per object, the records no read asked of yet: each is given an id as one does. */
  private readonly unnamed = new Map<string, Array<{ row: Row; writtenWith: readonly string[] }>>();
  /** The email each of the platform's tasks is named by. */
  private readonly emailOf = new Map<Row, Row>();
  /** The task the platform wrote each email for each person it is tied to; for nobody, under none. */
  private readonly tasksOf = new Map<Row, Map<string | undefined, Row>>();
  /** The quote each opportunity syncs with. */
  private readonly syncedWith = new Map<string, string>();

  constructor(private readonly ask: PlatformWritesAsk) {}

  /** Note a row the run creates. */
  created({ objectApiName, fields, placeholderId: id }: RehearsedRow): void {
    if (objectApiName === EMAIL_MESSAGE) this.email(id, fields);
    else if (objectApiName === EMAIL_RELATION) this.tie(id, fields);
    else if (objectApiName === OPPORTUNITY_LINE_OBJECT) this.copyOntoTheQuote(id, fields);
    else this.given(objectApiName, id, fields);
    this.post(objectApiName, id, fields);
  }

  /** Note an update the run makes after its inserts. */
  updated({ objectApiName, fields, recordId }: RehearsedUpdate): void {
    if (objectApiName === EMAIL_MESSAGE) {
      for (const email of this.held[EMAIL_MESSAGE].holding('Id', [comparedAs(recordId)])) {
        this.held[EMAIL_MESSAGE].set(email, fields);
      }
    } else if (this.ask.objectOf(recordId) !== undefined) {
      this.given(objectApiName, recordId, fields);
    }
  }

  /**
   * What the platform would answer a read of the target of the records kept
   * here; undefined for a statement that asks of none of them.
   */
  async answer(statement: PlainStatement): Promise<Row[] | undefined> {
    const { objectApiName, fields } = statement;
    const records = this.held[objectApiName];
    if (!records || records.empty) return undefined;
    // An org that follows its cases in no feed posts nothing: the run sends what it read.
    if (objectApiName === FEED_ITEM && (await this.ask.followsFeed(CASE)) === false) {
      return undefined;
    }
    // A task is named by its email, and by its relations.
    if (objectApiName === EMAIL_MESSAGE || objectApiName === TASK_RELATION) await this.name(TASK);
    await this.name(objectApiName);
    const writer = WRITERS.some((field) => fields.includes(field))
      ? await this.ask.writesAs()
      : undefined;
    return records
      .selected(statement)
      .map((row) =>
        Object.fromEntries(
          fields.map((field) => [
            field,
            row[field] ?? (WRITERS.some((each) => each === field) ? writer : undefined) ?? null,
          ]),
        ),
      );
  }

  /** What the platform writes as a record of the run holds these fields, at its creation or since. */
  private given(objectApiName: string, id: string, fields: Row): void {
    if (objectApiName === CONTACT) this.relateToItsAccount(id, fields[ACCOUNT_FIELD]);
    if (RELATION_OF[objectApiName]) this.relate(objectApiName, id, fields);
    if (objectApiName === OPPORTUNITY_OBJECT && filled(fields[SYNCED_QUOTE_FIELD])) {
      this.syncedWith.set(comparedAs(id), fields[SYNCED_QUOTE_FIELD]);
    }
  }

  /**
   * The post an org that follows its cases makes as it takes a record: that of
   * the creation of a case, and of a task or an event of one, on the record
   * itself, and that of an email, a comment or an article put under a case.
   * Each names what it tells of, which a real org leaves the run to find
   * (`whatPostsTellOf.ts`). A post of a creation read under another record is
   * sent, as the run sends it: no org was seen to make one there.
   */
  private post(objectApiName: string, id: string, fields: Row): void {
    const write = (type: string, parent: unknown): void => {
      this.write(FEED_ITEM, { Type: type, ParentId: parent, RelatedRecordId: id }, [id]);
    };
    const told = POST_OF.get(objectApiName);
    if (told) {
      const { type, parent } = told;
      if (objectApiName !== EMAIL_MESSAGE) {
        this.held[objectApiName].add({ ...madeNow(), ...fields, Id: id });
      }
      if (filled(fields[parent])) write(type, fields[parent]);
    }
    const what = fields['WhatId'];
    if (
      objectApiName === CASE ||
      (RELATION_OF[objectApiName] && filled(what) && this.isACase(what))
    ) {
      write(RECORD_CREATED_POST.value, id);
    }
  }

  /** Whether an id is of a case, the run's or the target's. */
  private isACase(id: string): boolean {
    return (this.ask.objectOf(id) ?? (id.startsWith(CASE_PREFIX) ? CASE : undefined)) === CASE;
  }

  /** Keep a record the platform writes, with the records it writes it with. */
  private write(objectApiName: string, fields: Row, writtenWith: readonly unknown[]): Row {
    const row = this.held[objectApiName].add({ ...madeNow(), ...fields });
    const waiting = this.unnamed.get(objectApiName) ?? [];
    waiting.push({ row, writtenWith: writtenWith.filter(filled) });
    this.unnamed.set(objectApiName, waiting);
    return row;
  }

  /** Give the records of an object that have none an id. */
  private async name(objectApiName: string): Promise<void> {
    if (!this.unnamed.has(objectApiName)) return;
    const newId = await this.ask.idsOf(objectApiName);
    const waiting = this.unnamed.get(objectApiName) ?? [];
    this.unnamed.delete(objectApiName);
    for (const { row, writtenWith } of waiting) {
      if (!this.held[objectApiName].has(row)) continue;
      const id = newId(writtenWith);
      this.held[objectApiName].set(row, { Id: id });
      if (objectApiName !== TASK) continue;
      this.relate(TASK, id, row);
      const email = this.emailOf.get(row);
      if (email) this.held[EMAIL_MESSAGE].set(email, { [EMAIL_TASK_FIELD]: id });
    }
  }

  /**
   * The direct relation of a contact, which follows its account: active, with
   * no role. That of an org with Contacts to Multiple Accounts: one without
   * has no such object, and nothing asks of it.
   */
  private relateToItsAccount(contact: string, account: unknown): void {
    if (!filled(account)) return;
    const relations = this.held[ACCOUNT_CONTACT_RELATION];
    const [own] = relations.holding(CONTACT_FIELD, [comparedAs(contact)]);
    if (own) relations.set(own, { [ACCOUNT_FIELD]: account });
    else {
      this.write(
        ACCOUNT_CONTACT_RELATION,
        { [CONTACT_FIELD]: contact, [ACCOUNT_FIELD]: account, IsDirect: true, IsActive: true },
        [contact],
      );
    }
  }

  /** The relations of a task or of an event with its who and its what. */
  private relate(activity: string, id: string, fields: Row): void {
    const relation = RELATION_OF[activity];
    for (const field of RELATED_TO) {
      if (!filled(fields[field])) continue;
      this.write(
        relation,
        {
          [ACTIVITY_OF_RELATION[relation]]: id,
          RelationId: fields[field],
          IsWhat: field === 'WhatId',
        },
        [id],
      );
    }
  }

  /**
   * An email: a relation to each address it carries, and, related to a record
   * other than a case, its task. The platform writes none for an email that
   * goes in related to nothing, its record left out of the clone: the run
   * sends that task (`emailWriteEdges`).
   */
  private email(id: string, fields: Row): void {
    const email = this.held[EMAIL_MESSAGE].add({ ...madeNow(), ...fields, Id: id });
    for (const type of ADDRESSES) {
      const addresses = filled(fields[type]) ? addressesOf(fields[type]) : [];
      for (const address of addresses) {
        this.write(
          EMAIL_RELATION,
          { EmailMessageId: id, RelationType: type, [RELATION_ADDRESS]: address },
          [id],
        );
      }
    }
    const onACase = emailOnACase(
      fields,
      (related) =>
        this.ask.objectOf(related) ?? (related.startsWith(CASE_PREFIX) ? CASE : undefined),
    );
    if (!onACase && filled(fields['RelatedToId'])) this.writeTask(email, undefined, [id]);
  }

  /**
   * A relation sent that ties an email of the run to a record: it takes the
   * one the email holds of its address. Tied to a contact or a lead, the
   * email's tasks are written again, one a person, and the email names the
   * first (`emailTasks.ts`).
   */
  private tie(relation: string, fields: Row): void {
    const { EmailMessageId: id, [TIED_TO]: named, RelationType: type } = fields;
    const [email] = this.held[EMAIL_MESSAGE].holding('Id', [comparedAs(id)]);
    if (!email || !filled(named)) return;
    const relations = this.held[EMAIL_RELATION];
    const byAddress = relations
      .holding('EmailMessageId', [comparedAs(id)])
      .find(
        (held) =>
          !filled(held[TIED_TO]) &&
          held['RelationType'] === type &&
          sameAddress(held[RELATION_ADDRESS], fields[RELATION_ADDRESS]),
      );
    if (byAddress) {
      relations.set(byAddress, { [TIED_TO]: named, SystemModstamp: madeNow()['SystemModstamp'] });
    } else {
      this.write(EMAIL_RELATION, { EmailMessageId: id, RelationType: type, [TIED_TO]: named }, [
        relation,
      ]);
    }
    if (!isAWho(named)) return;
    const tasks = this.tasksOf.get(email);
    const forNobody = tasks?.get(undefined);
    if (forNobody) {
      this.held[TASK].remove(forNobody);
      tasks?.delete(undefined);
    }
    if (!tasks?.has(comparedAs(named))) this.writeTask(email, named, [id, relation]);
  }

  /** The task the platform writes for an email, of a person or of nobody, which the email names when it is its first. */
  private writeTask(email: Row, who: string | undefined, writtenWith: readonly unknown[]): void {
    const task = this.write(
      TASK,
      {
        [TASK_SUBTYPE]: 'Email',
        WhoId: who ?? null,
        WhatId: email['RelatedToId'] ?? email['ParentId'] ?? null,
        Subject: `Email: ${String(email['Subject'] ?? '')}`,
        Status: 'Completed',
      },
      writtenWith,
    );
    const tasks = this.tasksOf.get(email) ?? new Map<string | undefined, Row>();
    if (tasks.size === 0) this.emailOf.set(task, email);
    this.tasksOf.set(email, tasks.set(who === undefined ? undefined : comparedAs(who), task));
  }

  /**
   * The line the platform copies of a product onto the quote its opportunity
   * syncs with, with its standard fields and none of the custom ones. A
   * product written before the sync is on has none (`SyncedQuoteLines.ts`).
   */
  private copyOntoTheQuote(product: string, fields: Row): void {
    const quote = this.syncedWith.get(comparedAs(fields['OpportunityId']));
    if (quote === undefined) return;
    this.write(
      QUOTE_LINE_OBJECT,
      {
        ...Object.fromEntries(Object.entries(fields).filter(([field]) => !field.endsWith('__c'))),
        [QUOTE_FIELD]: quote,
        [PAIRED_PRODUCT_FIELD]: product,
      },
      [product, fields['OpportunityId'], quote],
    );
  }
}

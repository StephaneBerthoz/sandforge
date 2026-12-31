import { describe, it, expect } from 'vitest';
import { directRelationsOfContacts } from '../../../core/common/directRelations.js';
import { settleEmailRelations } from '../../../core/common/emailRelations.js';
import { emailTasksOfTheTarget, emailsNaming, tiesOf } from '../../../core/common/emailTasks.js';
import {
  existingActivityRelations,
  tasksWrittenWithEmails,
} from '../../../core/common/platformRecords.js';
import { cpuTimer } from '../../../test/cpuTime.js';
import { quoteLinesUnder } from '../stages/SyncedQuoteLines.js';
import { PlatformWrites } from './PlatformWrites.js';
import { plainStatementOf } from './plainStatements.js';

const USER = '005TGT000000001AAA';
const PREFIX: Record<string, string> = {
  Account: '001',
  Contact: '003',
  Case: '500',
  Task: '00T',
  Event: '00U',
  EmailMessage: '02s',
};
const id = (object: string, n: number): string =>
  `${PREFIX[object] ?? 'a0X'}RHZ${String(n).padStart(9, '0')}AAA`;

/** The model of a rehearsal that creates the rows it is given, and how the run's own readers ask of it. */
function rehearsed() {
  const objects = new Map<string, string>();
  let made = 0;
  let written = 0;
  const platform = new PlatformWrites({
    idsOf: async (object) => () => id(object, 900_000 + written++),
    objectOf: (value) => objects.get(value),
    writesAs: async () => USER,
    followsFeed: async () => true,
  });
  const create = (objectApiName: string, fields: Record<string, unknown>): string => {
    const placeholderId = id(objectApiName, ++made);
    objects.set(placeholderId, objectApiName);
    platform.created({ seq: made, objectApiName, fields, placeholderId });
    return placeholderId;
  };
  const update = (recordId: string, fields: Record<string, unknown>): void =>
    platform.updated({ seq: 0, objectApiName: objects.get(recordId) ?? '', recordId, fields });
  const query = async (soql: string) => {
    const statement = plainStatementOf(soql);
    expect(statement, `a statement a rehearsal cannot read: ${soql}`).toBeDefined();
    return (statement && (await platform.answer(statement))) ?? [];
  };
  return { platform, create, update, query };
}

const SINCE = '2020-01-01T00:00:00.000Z';

describe('what the platform writes with the rows of a rehearsal', () => {
  it('relates each contact to its account, and none that has none', async () => {
    const { create, query } = rehearsed();
    const account = create('Account', { Name: 'Acme' });
    const kim = create('Contact', { LastName: 'Kim', AccountId: account });
    const lee = create('Contact', { LastName: 'Lee' });

    const relations = await directRelationsOfContacts(query, [kim, lee], ['Roles'], true);

    expect(relations).toEqual([
      {
        Id: expect.any(String),
        AccountId: account,
        ContactId: kim,
        Roles: null,
        IsDirect: true,
      },
    ]);
    // The same record, asked again.
    expect(await directRelationsOfContacts(query, [kim], ['Roles'], true)).toEqual(relations);
  });

  it('answers the reads of the relations of many contacts by those each names, not by all of them each time', async () => {
    const { create, query } = rehearsed();
    const account = create('Account', { Name: 'Acme' });
    const contacts = Array.from({ length: 120_000 }, () =>
      create('Contact', { AccountId: account }),
    );
    const worked = cpuTimer();

    // Two hundred contacts a read, all their relations direct.
    const relations = await directRelationsOfContacts(query, contacts, ['Roles']);

    expect(relations).toHaveLength(contacts.length);
    expect(worked()).toBeLessThan(5_000);
  });

  it('relates a contact to the account an update gives it, by the one relation it has', async () => {
    const { create, update, query } = rehearsed();
    const [one, other] = [create('Account', {}), create('Account', {})];
    const kim = create('Contact', { AccountId: one });
    const lee = create('Contact', {});
    const [before] = await directRelationsOfContacts(query, [kim], []);

    update(kim, { AccountId: other });
    update(lee, { AccountId: other });

    const [ofKim, ofLee] = await directRelationsOfContacts(query, [kim, lee], []);
    expect(ofKim).toEqual({ ...before, AccountId: other });
    expect(ofLee).toMatchObject({ ContactId: lee, AccountId: other });
  });

  it('relates a task to its who and its what, and an event to its who', async () => {
    const { create, query } = rehearsed();
    const [account, kim, lee] = [
      create('Account', {}),
      create('Contact', {}),
      create('Contact', {}),
    ];
    const task = create('Task', { WhoId: kim, WhatId: account });
    const event = create('Event', { WhoId: lee });

    const ofTheTask = [kim, account, lee].map((RelationId) => ({ TaskId: task, RelationId }));
    const { held } = await existingActivityRelations(query, 'TaskRelation', ofTheTask);
    expect([...held.keys()]).toEqual([0, 1]);
    const ofTheEvent = [lee, kim].map((RelationId) => ({ EventId: event, RelationId }));
    const { held: heldOfIt } = await existingActivityRelations(query, 'EventRelation', ofTheEvent);
    expect([...heldOfIt.keys()]).toEqual([0]);
  });

  it('writes an email a relation to each address, which the run ties to its person', async () => {
    const { create, query } = rehearsed();
    const kim = create('Contact', {});
    const email = create('EmailMessage', {
      FromAddress: 'support@example.com',
      ToAddress: 'kim@example.com; lee@example.com',
      ParentId: create('Case', {}),
    });
    const relation = {
      EmailMessageId: email,
      RelationId: kim,
      RelationType: 'ToAddress',
      RelationAddress: 'KIM@example.com',
    };

    const sent = { ...relation };
    expect(await settleEmailRelations(query, [sent])).toEqual({
      held: new Map(),
      untied: new Map(),
    });
    // The email holds the address: a relation goes with none otherwise, or is not sent.
    expect(sent).toHaveProperty('RelationAddress');

    create('EmailMessageRelation', relation);
    const { held } = await settleEmailRelations(query, [{ ...relation }]);
    expect([...held.keys()]).toEqual([0]);
    expect(await tiesOf(query, [kim], SINCE)).toEqual([
      { email, who: kim, at: expect.any(Number) },
    ]);
  });

  it('writes an email on another record than a case one task, which the email names', async () => {
    const { create, query } = rehearsed();
    const account = create('Account', {});
    const onIt = create('EmailMessage', { Subject: 'Hello', RelatedToId: account });
    const onACase = create('EmailMessage', { ParentId: create('Case', {}) });
    const onAHeldCase = create('EmailMessage', { ParentId: '500TGT000000001AAA' });

    const tasks = await tasksWrittenWithEmails(query, [onIt, onACase, onAHeldCase]);

    expect([...tasks.keys()]).toEqual([onIt]);
    const named = [...tasks.values()];
    const [task] = await emailTasksOfTheTarget(query, { whos: [], named, since: SINCE });
    expect(task).toMatchObject({
      Id: named[0],
      WhoId: null,
      WhatId: account,
      Subject: 'Email: Hello',
      CreatedById: USER,
    });
    expect(await emailsNaming(query, named, () => true)).toEqual(
      new Map([
        [named[0], { Id: onIt, ActivityId: named[0], ParentId: null, RelatedToId: account }],
      ]),
    );
  });

  it('writes an email a task for each person it is tied to, in place of the one of nobody, and none for a user', async () => {
    const { create, query } = rehearsed();
    const [kim, lee] = [create('Contact', {}), create('Contact', {})];
    const email = create('EmailMessage', { RelatedToId: create('Account', {}) });
    for (const RelationId of [USER, kim, lee, kim]) {
      create('EmailMessageRelation', {
        EmailMessageId: email,
        RelationId,
        RelationType: 'ToAddress',
      });
    }

    const tasks = await emailTasksOfTheTarget(query, { whos: [kim, lee], named: [], since: SINCE });

    expect(tasks.map((task) => task['WhoId'])).toEqual([kim, lee]);
    // The email names the first, and each has its relation to its person.
    expect((await tasksWrittenWithEmails(query, [email])).get(email)).toBe(tasks[0]['Id']);
    const relations = tasks.map((task) => ({ TaskId: task['Id'], RelationId: task['WhoId'] }));
    expect((await existingActivityRelations(query, 'TaskRelation', relations)).held.size).toBe(2);
  });

  it('copies a product onto the quote its opportunity syncs with, but for its custom fields', async () => {
    const { create, update, query } = rehearsed();
    const [synced, apart] = [create('Opportunity', {}), create('Opportunity', {})];
    const before = create('OpportunityLineItem', { OpportunityId: synced, Quantity: 1 });
    const quote = create('Quote', { OpportunityId: synced });
    update(synced, { SyncedQuoteId: quote });
    const product = create('OpportunityLineItem', {
      OpportunityId: synced,
      Quantity: 2,
      Engraving__c: 'JD',
    });
    const other = create('OpportunityLineItem', { OpportunityId: apart, Quantity: 3 });

    const lines = await quoteLinesUnder(
      query,
      [before, product, other].map((each, index) => ({ index, quote, product: each })),
      ['Quantity', 'Engraving__c'],
    );

    expect(lines).toEqual([
      expect.objectContaining({
        QuoteId: quote,
        OpportunityLineItemId: product,
        Quantity: 2,
        Engraving__c: null,
      }),
    ]);
  });

  it('answers nothing of an object the platform wrote none of, nor of any other', async () => {
    const { platform, create } = rehearsed();
    create('Account', { Name: 'Acme' });
    const asked = (soql: string) => platform.answer(plainStatementOf(soql) as never);
    expect(await asked('SELECT Id FROM TaskRelation WHERE IsWhat = false')).toBeUndefined();
    expect(await asked("SELECT Id FROM Account WHERE Name = 'Acme'")).toBeUndefined();
  });
});

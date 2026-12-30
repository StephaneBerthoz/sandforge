import { describe, expect, it } from 'vitest';

import { RequestBoundError } from '../../core/connection/requestTally.js';
import { countTied, tiedBeside, tiedStatements, type TiedQuery } from './tiedRecords.js';

const codeOf = (err: unknown): string => (err as { errorCode?: string }).errorCode ?? 'REFUSED';

/** An org that answers a count by the object it is of; an error for one is thrown. */
function orgOf(counts: Record<string, number | Error>): {
  query: TiedQuery;
  asked: Array<{ soql: string; scanAll: boolean }>;
} {
  const asked: Array<{ soql: string; scanAll: boolean }> = [];
  return {
    asked,
    query: async (soql, options) => {
      asked.push({ soql, scanAll: options?.scanAll === true });
      const of = / FROM (\w+) /.exec(soql)![1]!;
      const answer = counts[of] ?? 0;
      if (answer instanceof Error) throw answer;
      return soql.startsWith('SELECT COUNT() ')
        ? { totalSize: answer, records: [] }
        : { totalSize: 1, records: [{ attributes: { type: 'AggregateResult' }, tied: answer }] };
    },
  };
}

describe('tiedStatements', () => {
  it('counts the activities of whole objects in one statement, by the kind of record they point at', () => {
    const masked = ['Contact', 'Lead', 'Account', 'Opportunity'].map((objectApiName) => ({
      objectApiName,
    }));
    expect(tiedStatements('Task', masked)).toEqual([
      "SELECT COUNT() FROM Task WHERE Who.Type IN ('Contact', 'Lead') OR AccountId != null OR " +
        "What.Type IN ('Opportunity')",
    ]);
  });

  it('counts the emails by those they are with, and by the cases and the records they are on', () => {
    expect(tiedStatements('EmailMessage', [{ objectApiName: 'Contact' }])).toEqual([
      'SELECT COUNT() FROM EmailMessage WHERE Parent.ContactId != null',
      'SELECT COUNT_DISTINCT(EmailMessageId) tied FROM EmailMessageRelation WHERE ' +
        "RelationObjectType IN ('Contact')",
    ]);
  });

  it('holds a run with a filter to the records its filter gives, a statement a lookup', () => {
    const masked = [{ objectApiName: 'Contact', where: "Email LIKE '%@corp-sample.test'" }];
    const rows = "(SELECT Id FROM Contact WHERE Email LIKE '%@corp-sample.test')";
    expect(tiedStatements('Case', masked)).toEqual([
      `SELECT COUNT() FROM Case WHERE ContactId IN ${rows}`,
    ]);
    expect(tiedStatements('EmailMessage', masked)).toEqual([
      'SELECT COUNT_DISTINCT(EmailMessageId) tied FROM EmailMessageRelation WHERE RelationId IN ' +
        rows,
    ]);
  });

  it('counts nothing by the accounts held to person accounts when the contacts are masked whole', () => {
    const accounts = { objectApiName: 'Account', where: 'IsPersonAccount = true' };
    expect(tiedStatements('Case', [{ objectApiName: 'Contact' }, accounts])).toEqual([
      'SELECT COUNT() FROM Case WHERE ContactId != null',
    ]);
    expect(tiedStatements('Case', [accounts])).toEqual([
      'SELECT COUNT() FROM Case WHERE AccountId IN ' +
        '(SELECT Id FROM Account WHERE IsPersonAccount = true)',
    ]);
  });

  it('reads whether an activity may be about another object from its describe', () => {
    const child = (childSObject: string) => ({ childSObject, field: 'WhatId' });
    const masked = (children: string[]) => [
      {
        objectApiName: 'Visit__c',
        described: { childRelationships: children.map(child) },
      },
    ];
    expect(tiedStatements('Task', masked(['Task', 'Event']))).toEqual([
      "SELECT COUNT() FROM Task WHERE What.Type IN ('Visit__c')",
    ]);
    expect(tiedStatements('Task', masked(['Attachment']))).toEqual([]);
    expect(tiedStatements('Task', [{ objectApiName: 'Visit__c' }])).toEqual([]);
  });

  it('refuses a filter that does more than filter', () => {
    const masked = [{ objectApiName: 'Contact', where: 'Id != null) OR (Id != null' }];
    expect(() => tiedStatements('Case', masked)).toThrow(/Invalid SOQL WHERE/);
  });
});

describe('countTied', () => {
  const contacts = [{ objectApiName: 'Contact' }];

  it('counts the tasks, the cases and the emails of the contacts, and leaves out what has none', async () => {
    const org = orgOf({ Task: 12, Case: 2, EmailMessageRelation: 5 });

    expect(await countTied(org.query, contacts, codeOf)).toEqual([
      { objectApiName: 'Task', records: 12 },
      { objectApiName: 'Case', records: 2 },
      { objectApiName: 'EmailMessage', records: 5, neverChanged: true },
    ]);
  });

  it('says at least of emails two ties reach, which may be the same ones', async () => {
    const org = orgOf({ EmailMessage: 3, EmailMessageRelation: 5 });

    expect(await countTied(org.query, contacts, codeOf)).toEqual([
      { objectApiName: 'EmailMessage', records: 5, atLeast: true, neverChanged: true },
    ]);
  });

  it('counts the activities the org archived with the others', async () => {
    const org = orgOf({ Task: 1 });

    await countTied(org.query, contacts, codeOf);

    const task = org.asked.find(({ soql }) => soql.includes(' FROM Task '))!;
    expect(task.scanAll).toBe(true);
    expect(task.soql).toContain('IsDeleted = false');
  });

  it('counts none of an object the run masks itself', async () => {
    const org = orgOf({ Task: 12, Event: 4, Case: 2 });
    const masked = ['Contact', 'Task', 'Case'].map((objectApiName) => ({ objectApiName }));

    expect(tiedBeside(masked)).toEqual(['Event', 'EmailMessage']);
    expect(await countTied(org.query, masked, codeOf)).toEqual([
      { objectApiName: 'Event', records: 4 },
    ]);
  });

  it('says an object the org would not count, under its code, and one the bound came before', async () => {
    const refused = Object.assign(new Error('sObject type is not supported'), {
      errorCode: 'INVALID_TYPE',
    });
    const org = orgOf({ Task: new RequestBoundError(4), Case: refused });

    expect(await countTied(org.query, contacts, codeOf)).toEqual([
      { objectApiName: 'Task', records: null, unread: 'MAX_REQUESTS' },
      { objectApiName: 'Case', records: null, unread: 'INVALID_TYPE' },
    ]);
  });

  it('says what it did count of emails whose relations the org would not count', async () => {
    const org = orgOf({
      EmailMessage: 0,
      EmailMessageRelation: Object.assign(new Error('no'), { errorCode: 'QUERY_TIMEOUT' }),
    });

    expect(await countTied(org.query, contacts, codeOf)).toEqual([
      {
        objectApiName: 'EmailMessage',
        records: 0,
        atLeast: true,
        unread: 'QUERY_TIMEOUT',
        neverChanged: true,
      },
    ]);
  });
});

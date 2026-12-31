import { syncNoteWords } from '@sandforge/shared';
import { describe, expect, it, vi } from 'vitest';
import { fakeId } from '../../test/sampleSource.js';
import {
  GoneAlong,
  goneAlongUnreadWords,
  wentAlongWords,
  wouldGoAlongWords,
  type GoneAlongReads,
} from './goneAlong.js';
import { targetWriteFieldsOf } from './targetWriteFields.js';

/*
 * A target where the platform deletes with an account its contacts, tasks,
 * relations and history, and with a contact its tasks: an entitlement keeps
 * its account, whatever its describe says.
 */

type Row = Record<string, unknown> & { type: string };

const field = (name: string) => ({ name, type: 'string', createable: true });
const takes = (childSObject: string, name: string) => ({
  childSObject,
  field: name,
  cascadeDelete: true,
});
const DESCRIBES: Record<string, ReturnType<typeof targetWriteFieldsOf>> = {
  Account: targetWriteFieldsOf({
    name: 'Account',
    fields: [field('Name')],
    childRelationships: [
      takes('Contact', 'AccountId'),
      takes('Task', 'WhatId'),
      takes('AccountContactRelation', 'AccountId'),
      takes('AccountHistory', 'AccountId'),
      takes('Entitlement', 'AccountId'),
      { childSObject: 'Case', field: 'AccountId', restrictedDelete: true },
    ],
  }),
  Contact: targetWriteFieldsOf({
    name: 'Contact',
    fields: [field('LastName'), field('AccountId'), field('IsPersonAccount')],
    childRelationships: [
      takes('Task', 'WhoId'),
      takes('AccountContactRelation', 'ContactId'),
      takes('CampaignMember', 'ContactId'),
    ],
  }),
  AccountContactRelation: targetWriteFieldsOf({
    name: 'AccountContactRelation',
    fields: [field('AccountId'), field('ContactId'), field('IsDirect')],
    childRelationships: [],
  }),
  Task: targetWriteFieldsOf({ name: 'Task', fields: [], childRelationships: [] }),
  CampaignMember: targetWriteFieldsOf({
    name: 'CampaignMember',
    fields: [],
    childRelationships: [],
  }),
};
const WORKED = new Set([
  'Account',
  'Contact',
  'Task',
  'AccountContactRelation',
  'CampaignMember',
  'Entitlement',
  'Case',
]);

const [A, B] = [fakeId('001', 1), fakeId('001', 2)];
const [C, D] = [fakeId('003', 1), fakeId('003', 2)];
const [T, U] = [fakeId('00T', 1), fakeId('00T', 2)];
const R = fakeId('07k', 1);

function target(rows: readonly Row[], more: Partial<GoneAlongReads> = {}) {
  const asked: string[] = [];
  const query = async (soql: string): Promise<Array<Record<string, unknown>>> => {
    asked.push(soql);
    const filled = /^SELECT Id FROM (\w+) WHERE (\w+) != null LIMIT 1$/.exec(soql);
    if (filled) {
      return rows.filter((row) => row.type === filled[1] && row[filled[2]]).slice(0, 1);
    }
    const [, columns, object, lookup, ids] =
      /^SELECT (.+) FROM (\w+) WHERE (\w+) IN \((.+)\)$/.exec(soql) ?? [];
    return rows
      .filter((row) => row.type === object && ids.includes(`'${String(row[lookup])}'`))
      .map((row) =>
        Object.fromEntries(columns.split(', ').map((name) => [name, row[name] ?? null])),
      );
  };
  const reads: GoneAlongReads = {
    describe: async (name) => DESCRIBES[name],
    query,
    objects: async () => WORKED,
    ...more,
  };
  return { asked, along: new GoneAlong(reads) };
}

describe('what goes along with the records a run deletes', () => {
  it('counts what a person made under them, once each, and leaves out what the run deletes itself', async () => {
    const { along } = target([
      { type: 'Contact', Id: C, AccountId: A },
      // Of the contact and of the account both: one task.
      { type: 'Task', Id: T, WhatId: A, WhoId: C },
      { type: 'AccountContactRelation', Id: R, AccountId: A, ContactId: D, IsDirect: false },
    ]);

    await along.under('Contact', [C]);
    await along.under('Account', [A]);

    expect(along.with('Contact')).toEqual([{ objectApiName: 'Task', records: 1 }]);
    expect(along.with('Account')).toEqual([
      { objectApiName: 'AccountContactRelation', records: 1 },
    ]);
    expect(along.all).toEqual({
      goneAlong: [
        { objectApiName: 'Task', records: 1 },
        { objectApiName: 'AccountContactRelation', records: 1 },
      ],
    });
  });

  it('follows what goes along down to what hangs from it', async () => {
    const { along } = target([
      { type: 'Contact', Id: C, AccountId: A },
      { type: 'Task', Id: T, WhoId: C },
    ]);

    await along.under('Account', [A]);

    expect(along.with('Account')).toEqual([
      { objectApiName: 'Contact', records: 1 },
      { objectApiName: 'Task', records: 1 },
    ]);
  });

  it('leaves out what the platform keeps behind a record, what it makes with one, and what keeps its parent', async () => {
    const { along, asked } = target([
      { type: 'AccountHistory', Id: fakeId('017', 1), AccountId: A },
      { type: 'Entitlement', Id: fakeId('550', 1), AccountId: A },
      { type: 'Case', Id: fakeId('500', 1), AccountId: A },
      { type: 'AccountContactRelation', Id: R, AccountId: A, ContactId: C, IsDirect: true },
      { type: 'Contact', Id: C, AccountId: A, IsPersonAccount: true },
      // Of a person account's own contact, which is not said, a task that is.
      { type: 'Task', Id: T, WhoId: C },
    ]);

    await along.under('Account', [A]);

    expect(along.with('Account')).toEqual([{ objectApiName: 'Task', records: 1 }]);
    expect(asked.filter((soql) => /FROM (?:AccountHistory|Entitlement|Case)\b/.test(soql))).toEqual(
      [],
    );
  });

  it('counts what went with the records deleted alone, and names each once with the record it went with', async () => {
    const { along } = target([
      { type: 'Task', Id: T, WhatId: A },
      { type: 'Task', Id: U, WhatId: B },
    ]);
    await along.under('Account', [A, B]);

    expect(along.wentWith([A])).toEqual([{ objectApiName: 'Task', rows: [{ id: T, under: A }] }]);
    expect(along.wentWith([A])).toEqual([]);
    expect(along.said('Account', 1, wentAlongWords, (id) => id === A)).toEqual({
      notes: [wentAlongWords(1, 'Account', [{ objectApiName: 'Task', records: 1 }])],
      delta: { goneAlong: [{ objectApiName: 'Task', records: 1 }] },
    });
    expect(along.said('Account', 0, wentAlongWords)).toEqual({ notes: [], delta: {} });
  });

  it('asks a lookup nothing fills once, past the records one statement names', async () => {
    const accounts = Array.from({ length: 401 }, (_, at) => fakeId('001', 1000 + at));
    const { along, asked } = target([{ type: 'Task', Id: T, WhatId: accounts[400] }]);

    await along.under('Account', accounts);

    expect(along.with('Account')).toEqual([{ objectApiName: 'Task', records: 1 }]);
    expect(asked.filter((soql) => soql.includes('FROM Contact'))).toHaveLength(1);
    expect(asked.filter((soql) => soql.includes('FROM Task WHERE WhatId IN'))).toHaveLength(3);
  });

  it('says what could not be read, with why, and counts the rest', async () => {
    const refusing = target([]);
    const query = vi.fn(async (soql: string) => {
      if (soql.includes('FROM Task')) throw new Error('INSUFFICIENT_ACCESS: no Task');
      return soql.includes('FROM Contact WHERE') ? [{ Id: C, AccountId: A }] : [];
    });
    const { along } = target([], { query });

    await along.under('Account', [A]);

    const why = 'Task: INSUFFICIENT_ACCESS: no Task';
    expect(along.said('Account', 1, wouldGoAlongWords)).toEqual({
      notes: [
        wouldGoAlongWords(1, 'Account', [{ objectApiName: 'Contact', records: 1 }]),
        goneAlongUnreadWords('Account', why),
      ],
      delta: { goneAlong: [{ objectApiName: 'Contact', records: 1 }], goneAlongUnread: why },
    });
    // Nothing under it, and nothing to say.
    await refusing.along.under('Account', [A]);
    expect(refusing.along.said('Account', 1, wouldGoAlongWords)).toEqual({ notes: [], delta: {} });
  });

  it('says so of an org that would not list its objects, or describe the one deleted from', async () => {
    const unlisted = target([], {
      objects: async () => {
        throw new Error('REQUEST_LIMIT_EXCEEDED');
      },
    }).along;
    await unlisted.under('Account', [A]);
    expect(unlisted.all).toEqual({ goneAlongUnread: 'REQUEST_LIMIT_EXCEEDED' });

    // Not asked for, nothing is read, nor said.
    const { along, asked } = target([{ type: 'Task', Id: T, WhatId: A }], { objects: undefined });
    await along.under('Account', [A]);
    expect(along.all).toEqual({});
    expect(asked).toEqual([]);
  });

  it('is told in words the page says in its own language', () => {
    const along = [
      { objectApiName: 'Task', records: 1 },
      { objectApiName: 'AccountContactRelation', records: 2 },
    ];
    const listed = 'Task: 1, AccountContactRelation: 2';
    expect(syncNoteWords(wouldGoAlongWords(3, 'Account', along))).toEqual([
      { key: 'syncNotes.wouldGoAlong', params: { count: 3, object: 'Account', along: listed } },
    ]);
    expect(syncNoteWords(wentAlongWords(3, 'Account', along))).toEqual([
      { key: 'syncNotes.run.wentAlong', params: { count: 3, object: 'Account', along: listed } },
    ]);
    expect(syncNoteWords(goneAlongUnreadWords('Account', 'Task: no access'))).toEqual([
      { key: 'syncNotes.goneAlongUnread', params: { object: 'Account', why: 'Task: no access' } },
    ]);
  });
});

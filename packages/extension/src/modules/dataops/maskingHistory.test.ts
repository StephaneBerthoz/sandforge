import { describe, expect, it } from 'vitest';

import {
  HISTORY_COUNT_RECORDS,
  countFeedLeft,
  countHistoryLeft,
  countHistoryLines,
  namesPerStatement,
  historyFieldNames,
  historyNotDeletableMessage,
  historyOf,
  historyOrgOf,
  notDeletable,
  purgeHistoryLines,
  readMaskingHistory,
  saidOfHistory,
} from './maskingHistory.js';
import { historyHoldsValues } from '@sandforge/shared';
import { C1, C2, C3, fakeOrg, idOf, LINES, POSTS, type Line } from './maskingHistory.fixtures.js';

describe('historyOf', () => {
  it('finds the history object and its field naming the record by the child relationship Histories', () => {
    expect(
      historyOf({
        childRelationships: [
          {
            childSObject: 'OpportunityHistory',
            field: 'OpportunityId',
            relationshipName: 'OpportunityHistories',
          },
          {
            childSObject: 'OpportunityFieldHistory',
            field: 'OpportunityId',
            relationshipName: 'Histories',
          },
        ],
      }),
    ).toEqual({ historyObject: 'OpportunityFieldHistory', parentField: 'OpportunityId' });
    expect(
      historyOf({
        childRelationships: [
          { childSObject: 'Box__History', field: 'ParentId', relationshipName: 'Histories' },
        ],
      }),
    ).toEqual({ historyObject: 'Box__History', parentField: 'ParentId' });
  });

  it('finds none on an object with no Histories relationship', () => {
    expect(historyOf({ childRelationships: [] })).toBeUndefined();
    expect(historyOf({})).toBeUndefined();
  });
});

describe('historyFieldNames', () => {
  it('names each field, the compound field it is part of, and Account’s name as TextName', () => {
    const described = {
      fields: [
        { name: 'MailingStreet', compoundFieldName: 'MailingAddress' },
        { name: 'FirstName', compoundFieldName: 'Name' },
        { name: 'Email' },
      ],
    };
    expect(
      historyFieldNames('Contact', ['MailingStreet', 'FirstName', 'Email'], described),
    ).toEqual(['MailingStreet', 'MailingAddress', 'FirstName', 'Name', 'Email']);
    expect(historyFieldNames('Account', ['Name'], { fields: [{ name: 'Name' }] })).toEqual([
      'Name',
      'TextName',
    ]);
  });

  it('leaves out a name a statement could not carry', () => {
    expect(historyFieldNames('Contact', ["Email') OR (Id != '"], {})).toEqual([]);
  });
});

describe('readMaskingHistory', () => {
  it('says the fields written that the history tracks, the lines holding their values, and whether they can be deleted', async () => {
    const org = fakeOrg({ tracked: ['Email', 'Phone'], lines: LINES, deletable: true });
    const read = await readMaskingHistory(
      org,
      [
        {
          objectApiName: 'Contact',
          fields: ['Email', 'Phone', 'FirstName'],
          records: { all: true },
        },
      ],
      { count: true },
    );
    expect(read).toEqual([
      expect.objectContaining({
        objectApiName: 'Contact',
        historyObject: 'ContactHistory',
        trackedFields: ['Email', 'Phone'],
        rows: 4,
        deletable: true,
      }),
    ]);
    // The created lines and the lines of a field the run does not write are not counted.
    expect(org.statements).toContain(
      "SELECT COUNT() FROM ContactHistory WHERE Field IN ('Email', 'Phone', 'FirstName', 'Name')",
    );
  });

  it('counts only the lines of the records a condition selects, by their ids, and says at least past the bound', async () => {
    const contacts = Array.from({ length: HISTORY_COUNT_RECORDS + 5 }, (_, i) => ({
      Id: idOf('003', i + 1),
      Selected: i !== 1,
    }));
    const org = fakeOrg({ tracked: ['Email'], lines: LINES, contacts });
    const [read] = await readMaskingHistory(
      org,
      [{ objectApiName: 'Contact', fields: ['Email'], records: { where: 'Selected = true' } }],
      { count: true },
    );
    // C2 is not selected; C1 and C3 are among the first records read.
    expect(read).toMatchObject({ rows: 2, atLeast: true });
    expect(org.statements).toContain(
      `SELECT Id FROM Contact WHERE Selected = true ORDER BY Id LIMIT ${HISTORY_COUNT_RECORDS + 1}`,
    );
  });

  it('leaves out an object whose history tracks none of the fields written, or that has none', async () => {
    const untracked = fakeOrg({ tracked: ['Department'], lines: LINES });
    expect(
      await readMaskingHistory(
        untracked,
        [{ objectApiName: 'Contact', fields: ['Email'], records: { all: true } }],
        { count: true },
      ),
    ).toEqual([]);
    const none = fakeOrg({ tracked: ['Email'], noHistory: true });
    expect(
      await readMaskingHistory(
        none,
        [{ objectApiName: 'Contact', fields: ['Email'], records: { all: true } }],
        { count: true },
      ),
    ).toEqual([]);
  });

  it('keeps an object whose tracking the org would not say, counts its lines, and says why', async () => {
    const org = fakeOrg({ toolingRefused: 'INSUFFICIENT_ACCESS: View Setup', lines: LINES });
    const [read] = await readMaskingHistory(
      org,
      [{ objectApiName: 'Contact', fields: ['Email'], records: { ids: [C1, C2] } }],
      { count: true },
    );
    expect(read).toMatchObject({
      trackedFields: [],
      rows: 2,
      deletable: false,
      unread: expect.stringContaining('View Setup'),
    });
  });

  it('takes the definitions it is given, and asks FieldDefinition only of the objects it was not', async () => {
    const org = fakeOrg({ lines: LINES, deletable: true });
    const given = new Map([
      [
        'contact',
        {
          fields: new Map([
            ['email', { name: 'Email', complianceGroups: [], historyTracked: true }],
          ]),
        },
      ],
    ]);
    const [read] = await readMaskingHistory(
      org,
      [{ objectApiName: 'Contact', fields: ['Email'], records: { all: true } }],
      { count: true, definitions: given },
    );
    expect(read).toMatchObject({ trackedFields: ['Email'], rows: 3 });
    expect(org.statements.some((s) => s.includes('FieldDefinition'))).toBe(false);
    // A refusal given is the org's answer already: not asked again either.
    const refused = await readMaskingHistory(
      org,
      [{ objectApiName: 'Contact', fields: ['Email'], records: { all: true } }],
      { count: false, definitions: new Map([['Contact', { fields: new Map(), refused: 'no' }]]) },
    );
    expect(refused[0]?.unread).toContain('no');
    expect(org.statements.some((s) => s.includes('FieldDefinition'))).toBe(false);
  });

  it('reads no line when asked not to count', async () => {
    const org = fakeOrg({ tracked: ['Email'], lines: LINES, deletable: true });
    const [read] = await readMaskingHistory(
      org,
      [{ objectApiName: 'Contact', fields: ['Email'], records: { all: true } }],
      { count: false },
    );
    expect(read?.rows).toBeUndefined();
    expect(org.statements.some((s) => s.includes('COUNT()'))).toBe(false);
  });
});

describe('readMaskingHistory over a feed', () => {
  const name = {
    ...{ objectApiName: 'Contact', fields: ['FirstName', 'LastName'] },
    records: { all: true as const },
  };

  it('says the posts that already hold a value of what the run writes, though no history tracks it', async () => {
    const org = fakeOrg({ tracked: [], followed: true, posts: POSTS });
    expect(await readMaskingHistory(org, [name], { count: true })).toEqual([
      expect.objectContaining({
        ...{ objectApiName: 'Contact', historyObject: 'ContactFeed', feed: true },
        ...{ trackedFields: ['FirstName', 'LastName'], rows: 4, commented: 1 },
        ...{ withOtherFields: 1, deletable: true },
      }),
    ]);
  });

  it('counts them for the records a condition selects, whose ids it reads once with those of the history', async () => {
    const org = fakeOrg({
      ...{ tracked: ['Email'], lines: LINES, followed: true, posts: POSTS },
      contacts: [C1, C2].map((Id) => ({ Id, Selected: true })),
    });
    const read = await readMaskingHistory(
      org,
      [
        {
          objectApiName: 'Contact',
          fields: ['Email', 'LastName'],
          records: { where: 'Selected = true' },
        },
      ],
      { count: true },
    );
    expect(read.map((o) => [o.historyObject, o.rows])).toEqual([
      ['ContactHistory', 2],
      ['ContactFeed', 2],
    ]);
    expect(org.statements.filter((s) => s.startsWith('SELECT Id FROM Contact '))).toHaveLength(1);
  });

  it('says a feed that holds none with no post, and one it could not read', async () => {
    const none = fakeOrg({ followed: true, posts: [] });
    const [empty] = await readMaskingHistory(none, [name], { count: true });
    expect(empty).toMatchObject({ historyObject: 'ContactFeed', feed: true, rows: 0 });
    // Nothing to say of it, and nothing to delete: a reader of the plan counts its read.
    expect(historyHoldsValues(empty!)).toBe(false);
    const closed = fakeOrg({ followed: true, feedRefused: 'no access to Chatter' });
    const [read] = await readMaskingHistory(closed, [name], { count: true });
    expect(read).toMatchObject({ unread: 'its posts were not counted: no access to Chatter' });
    expect(historyHoldsValues(read!)).toBe(true);
  });

  it('gives the page and the command line no part of a statement', async () => {
    const org = fakeOrg({ followed: true, posts: POSTS });
    const [read] = await readMaskingHistory(org, [name], { count: true });
    expect(Object.keys(saidOfHistory(read!)).sort()).toEqual([
      ...['commented', 'deletable', 'feed', 'historyObject', 'objectApiName', 'rows'],
      ...['trackedFields', 'withOtherFields'],
    ]);
  });
});

describe('countFeedLeft', () => {
  it('counts the posts that hold a value of the fields for the records given', async () => {
    const org = fakeOrg({ followed: true, posts: POSTS });
    expect(await countFeedLeft(org, 'Contact', ['FirstName'], [C1, C2])).toEqual({
      ...{ historyObject: 'ContactFeed', left: 2, commented: 1 },
    });
  });

  it('says none where the org does not follow the object, and what it said when it would not tell', async () => {
    expect(await countFeedLeft(fakeOrg(), 'Contact', ['FirstName'], [C1])).toEqual({ none: true });
    const closed = fakeOrg({ followed: true, feedRefused: 'no access to Chatter' });
    expect(await countFeedLeft(closed, 'Contact', ['FirstName'], [C1])).toEqual({
      unread: 'no access to Chatter',
    });
  });
});

describe('historyOrgOf', () => {
  it('follows the pages of a statement and those of a sub-select under a row', async () => {
    const pages: Record<string, unknown> = {
      '/more': { done: true, records: [{ Id: 'b', Under: null }] },
      '/under': { done: true, records: [{ n: 2 }] },
    };
    const asked: string[] = [];
    const conn = {
      query: async () => ({
        ...{ done: false, nextRecordsUrl: '/more' },
        records: [
          { Id: 'a', Under: { done: false, nextRecordsUrl: '/under', records: [{ n: 1 }] } },
        ],
      }),
      queryMore: async (url: string) => {
        asked.push(url);
        return pages[url];
      },
    };
    const sent: string[] = [];
    const org = historyOrgOf(conn as never, (what) => sent.push(what));
    expect(await org.rows('SELECT Id, (SELECT n FROM Under) FROM X')).toEqual([
      { Id: 'a', Under: { done: true, nextRecordsUrl: '/under', records: [{ n: 1 }, { n: 2 }] } },
      { Id: 'b', Under: null },
    ]);
    expect(asked).toEqual(['/more', '/under']);
    expect(sent).toHaveLength(3);
  });
});

describe('a field tracked without its value', () => {
  // On a scratch org whose cases track Description, a change of it wrote
  // {"Field":"Description","DataType":"StringPlusClob","OldValue":null,"NewValue":null};
  // a rich text, HtmlStringPlusClob, the same. Such a line holds nothing to mask.
  const longLines: Line[] = [
    ...LINES,
    { Id: idOf('017', 20), parent: C1, Field: 'Description' },
    { Id: idOf('017', 21), parent: C2, Field: 'Notes__c' },
    { Id: idOf('017', 22), parent: C2, Field: 'Short__c' },
  ];

  it('is said tracked without its value, and its lines are not counted among those that hold one', async () => {
    const org = fakeOrg({
      tracked: ['Email', 'Description', 'Notes__c', 'Short__c'],
      lines: longLines,
    });
    const [read] = await readMaskingHistory(
      org,
      [
        {
          objectApiName: 'Contact',
          fields: ['Email', 'Description', 'Notes__c', 'Short__c'],
          records: { all: true },
        },
      ],
      { count: true },
    );
    expect(read).toMatchObject({
      trackedFields: ['Email', 'Short__c'],
      withoutValue: ['Description', 'Notes__c'],
      // Three Email lines and the 255-character text area's; not the long text's nor the rich text's.
      rows: 4,
    });
    expect(org.statements.at(-1)).toBe(
      "SELECT COUNT() FROM ContactHistory WHERE Field IN ('Email', 'Short__c')",
    );
  });

  it('keeps an object whose only tracked field is one, needing no delete, and refuses no run for it', async () => {
    const org = fakeOrg({ tracked: ['Description'], lines: longLines, deletable: false });
    const read = await readMaskingHistory(
      org,
      [{ objectApiName: 'Contact', fields: ['Description', 'Phone'], records: { all: true } }],
      { count: true },
    );
    expect(read).toEqual([
      expect.objectContaining({ trackedFields: [], withoutValue: ['Description'], rows: 1 }),
    ]);
    expect(notDeletable(read)).toEqual([]);
    expect(historyHoldsValues(read[0]!)).toBe(false);
  });

  it('is left by the purge and by the count of what is left', async () => {
    const org = fakeOrg({ lines: longLines });
    const described = await org.describe('Contact');
    const names = historyFieldNames('Contact', ['Email', 'Description', 'Notes__c'], described);
    expect(names).toEqual(['Email']);
    await purgeHistoryLines(
      org,
      { historyObject: 'ContactHistory', parentField: 'ContactId', names },
      [C1, C2],
    );
    expect(
      org.lines.filter((l) => l.Field === 'Description' || l.Field === 'Notes__c'),
    ).toHaveLength(2);
    expect(await countHistoryLeft(org, 'Contact', ['Description', 'Notes__c'], [C1, C2])).toEqual({
      historyObject: 'ContactHistory',
      left: 0,
    });
  });
});

describe('purgeHistoryLines', () => {
  const of = {
    historyObject: 'ContactHistory',
    parentField: 'ContactId',
    names: ['Email', 'Phone'],
  };

  it('deletes the lines of the masked fields of the masked records only, and leaves the created lines', async () => {
    const org = fakeOrg({ lines: LINES });
    const purged = await purgeHistoryLines(org, of, [C1, C2]);
    expect(purged).toMatchObject({ deleted: 3, refused: 0, left: 0, notReached: [] });
    expect(org.lines.map((line) => line.Id)).toEqual([
      idOf('017', 1),
      idOf('017', 4),
      idOf('017', 6),
      idOf('017', 7),
    ]);
  });

  it('reads two hundred records at a time and deletes two hundred lines a call', async () => {
    const parents = Array.from({ length: 250 }, (_, i) => idOf('003', i + 1));
    const lines = parents.flatMap((parent, i) => [
      { Id: idOf('017', 2 * i + 1), parent, Field: 'Email' },
      { Id: idOf('017', 2 * i + 2), parent, Field: 'Phone' },
    ]);
    const org = fakeOrg({ lines });
    const purged = await purgeHistoryLines(org, of, parents);
    expect(purged).toMatchObject({ deleted: 500, refused: 0, left: 0 });
    expect(org.deletes.every((call) => call.length - 1 <= 200)).toBe(true);
    expect(org.deletes.map((call) => call.length - 1)).toEqual([200, 200, 100]);
    // Of the first two hundred records: their lines read, deleted in two calls, counted again.
    expect(purged.mostPerCall).toBe(4);
  });

  it('counts what the org refuses to delete, and the lines left after', async () => {
    const org = fakeOrg({ lines: LINES, undeletable: [idOf('017', 3)] });
    const purged = await purgeHistoryLines(org, of, [C1]);
    expect(purged).toMatchObject({ deleted: 1, refused: 1, left: 1 });
    expect(purged.errors).toEqual(['insufficient access rights']);
  });

  it('gives back the records whose lines it could not read, with why, and goes on', async () => {
    const parents = Array.from({ length: 250 }, (_, i) => idOf('003', i + 1));
    const lines = parents.map((parent, i) => ({ Id: idOf('017', i + 1), parent, Field: 'Email' }));
    const org = fakeOrg({ lines, linesRefused: (n) => (n === 1 ? 'QUERY_TIMEOUT' : undefined) });
    expect(await purgeHistoryLines(org, of, parents)).toMatchObject({
      ...{ deleted: 50, refused: 0, left: 0, errors: [], notReached: [] },
      unread: { ids: parents.slice(0, 200), why: ['QUERY_TIMEOUT'] },
    });
  });

  it('knows what is left from the answers of its deletes when the count after them fails, and not without one', async () => {
    const countFails = {
      ...{ lines: LINES, undeletable: [idOf('017', 3)] },
      linesRefused: (n: number) => (n > 1 ? 'QUERY_TIMEOUT' : undefined),
    };
    expect(await purgeHistoryLines(fakeOrg(countFails), of, [C1])).toMatchObject({
      ...{ deleted: 1, refused: 1, left: 1, errors: ['insufficient access rights'] },
      unread: { ids: [], why: [] },
    });
    const org = fakeOrg({ ...countFails, deletesUnanswered: true });
    expect(await purgeHistoryLines(org, of, [C1])).toMatchObject({
      ...{ deleted: 0, refused: 0, left: 0, errors: [] },
      unread: { ids: [C1], why: ['QUERY_TIMEOUT'] },
    });
  });

  it('gives back the records a stop came before', async () => {
    const parents = Array.from({ length: 450 }, (_, i) => idOf('003', i + 1));
    const org = fakeOrg({ lines: [] });
    let reads = 0;
    const purged = await purgeHistoryLines(org, of, parents, () => reads++ >= 1);
    expect(purged.notReached).toEqual(parents.slice(200));
  });

  it('hears a stop before each call that deletes, and gives back the records whose lines it left', async () => {
    const parents = Array.from({ length: 250 }, (_, i) => idOf('003', i + 1));
    const lines = parents.flatMap((parent, i) => [
      { Id: idOf('017', 2 * i + 1), parent, Field: 'Email' },
      { Id: idOf('017', 2 * i + 2), parent, Field: 'Phone' },
    ]);
    const org = fakeOrg({ lines });

    // Of the four hundred lines of the first two hundred records, two hundred go.
    const purged = await purgeHistoryLines(org, of, parents, () => org.deletes.length >= 1);

    expect(org.deletes).toHaveLength(1);
    expect(purged).toMatchObject({ deleted: 200, notReached: parents });
    expect(org.lines).toHaveLength(300);
  });
});

describe('countHistoryLeft', () => {
  it('counts the lines still holding a value of the fields for the records given', async () => {
    const org = fakeOrg({ lines: LINES });
    expect(await countHistoryLeft(org, 'Contact', ['Email'], [C1, C3])).toEqual({
      historyObject: 'ContactHistory',
      left: 2,
    });
  });

  it('says none for an object with no history, and what the org said when it would not tell', async () => {
    expect(
      await countHistoryLeft(fakeOrg({ noHistory: true }), 'Contact', ['Email'], [C1]),
    ).toEqual({ none: true });
    expect(await countHistoryLeft(fakeOrg(), 'Widget__c', ['Email'], [C1])).toEqual({
      unread: 'INVALID_TYPE: Widget__c',
    });
  });
});

describe('the lines of an object of hundreds of masked fields', () => {
  const names = Array.from({ length: 700 }, (_, n) => `Reference_Of_The_Line_${n}__c`);
  const of = { historyObject: 'ContactHistory', parentField: 'ContactId', names };
  const parents = Array.from({ length: 200 }, (_, i) => idOf('003', i + 1));
  const lines = [0, 350, 699].map((n, i) => ({
    ...{ Id: idOf('017', i + 1), parent: parents[i]!, Field: names[n]! },
  }));

  it('are counted and deleted by statements the org takes, each once', async () => {
    const org = fakeOrg({ lines });
    expect(await countHistoryLines(org, 'Contact', of, { all: true })).toEqual({ rows: 3 });
    expect(await countHistoryLines(org, 'Contact', of, { ids: parents })).toEqual({ rows: 3 });
    expect(await purgeHistoryLines(org, of, parents)).toMatchObject({
      ...{ deleted: 3, refused: 0, left: 0 },
      mostPerCall: 2 * namesPerStatement(names).length + 1,
    });
    expect(org.statements.length).toBeGreaterThan(4);
    for (const soql of org.statements) {
      expect(encodeURIComponent(soql).length).toBeLessThan(14_000);
    }
  });

  it('go in one statement where their names fit, and in none without a name', () => {
    expect(namesPerStatement(['Email', 'Phone'])).toEqual([['Email', 'Phone']]);
    expect(namesPerStatement([])).toEqual([]);
    expect(namesPerStatement(names).flat()).toEqual(names);
  });
});

describe('countHistoryLines', () => {
  it('counts nothing for a field list a statement could not carry', async () => {
    const org = fakeOrg({ lines: LINES });
    expect(
      await countHistoryLines(
        org,
        'Contact',
        { historyObject: 'ContactHistory', parentField: 'ContactId', names: [] },
        { all: true },
      ),
    ).toEqual({ rows: 0 });
    expect(org.statements).toEqual([]);
  });
});

describe('the sentences', () => {
  it('names the history objects the user may not delete from and the two gestures in Setup', () => {
    const message = historyNotDeletableMessage([
      {
        objectApiName: 'Contact',
        historyObject: 'ContactHistory',
        trackedFields: ['Email'],
        deletable: false,
      },
    ]);
    expect(message).toContain('ContactHistory');
    expect(message).toContain('Enable Delete from Field History');
    expect(message).toContain('Delete From Field History');
    expect(message).toMatch(/^Nothing was written/);
    expect(message).not.toContain('Chatter');
  });

  it('names the feeds it may not delete from, and what it takes', () => {
    const feed = {
      ...{ objectApiName: 'Contact', historyObject: 'ContactFeed', feed: true as const },
      ...{ trackedFields: ['LastName'], rows: 3, deletable: false },
    };
    const message = historyNotDeletableMessage([feed]);
    expect(message).toBe(
      'Nothing was written: this user cannot delete the posts of its feed (ContactFeed). The ' +
        'posts of a feed are deleted by a user who has access to Chatter. Deleting a post ' +
        'someone else made takes the "Modify All Data" permission, or "Moderate Chatter". Or ' +
        'run it without deleting the history.',
    );
  });
});

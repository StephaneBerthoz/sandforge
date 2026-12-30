import { describe, expect, it } from 'vitest';

import type { MaskingFoundAs } from '@sandforge/shared';

import { readTied, tiedRequests, type MaskedAndRead, type TiedLook } from './tiedRecordsHeld.js';

type Row = Record<string, unknown> & { Id: string };

const CONTACT = '003000000000001AAA';
const OTHER = '003000000000002AAA';

const FIELDS: Record<string, Array<{ name: string; type: string }>> = {
  Task: [
    { name: 'Id', type: 'id' },
    { name: 'WhoId', type: 'reference' },
    { name: 'Subject', type: 'combobox' },
    { name: 'Description', type: 'textarea' },
    { name: 'ActivityDate', type: 'date' },
  ],
  Event: [{ name: 'Subject', type: 'combobox' }],
  Case: [
    { name: 'ContactId', type: 'reference' },
    { name: 'Subject', type: 'string' },
    { name: 'SuppliedEmail', type: 'email' },
  ],
  EmailMessageRelation: [{ name: 'RelationAddress', type: 'string' }],
  EmailMessage: [
    { name: 'ToAddress', type: 'string' },
    { name: 'TextBody', type: 'textarea' },
  ],
};

/** An org holding `rows`, that answers a statement by a lookup, `page` of them at a time. */
function orgOf(rows: Record<string, Row[]>, options: { page?: number; room?: number } = {}) {
  const asked: string[] = [];
  const left = { room: options.room ?? 1_000 };
  const look = (masked: MaskedAndRead[]): TiedLook => ({
    masked,
    describe: async (name) => {
      asked.push(`describe ${name}`);
      left.room -= 1;
      if (!FIELDS[name]) throw Object.assign(new Error('none'), { errorCode: 'NOT_FOUND' });
      return { name, fields: FIELDS[name] };
    },
    query: async (soql) => {
      asked.push(soql);
      left.room -= 1;
      const read =
        /^SELECT (.+) FROM (\w+) WHERE (?:\()?(\w+) IN \((.+?)\)(?: AND Id > '(\w+)')?(?: AND Id <= '(\w+)')?\)?(?: AND IsDeleted = false)? ORDER BY Id LIMIT 2000$/.exec(
          soql,
        );
      if (!read) throw new Error(`Not a statement this org reads: ${soql}`);
      const [, columns, object, field, list, after, last] = read;
      const ids = new Set([...list!.matchAll(/'(\w+)'/g)].map((m) => m[1]!));
      const found = (rows[object!] ?? [])
        .filter((row) => ids.has(String(row[field!])) && (after === undefined || row.Id > after))
        .filter((row) => last === undefined || row.Id <= last)
        .sort((a, b) => a.Id.localeCompare(b.Id));
      const records = found
        .slice(0, options.page ?? 2_000)
        .map((row) => Object.fromEntries(columns!.split(', ').map((c) => [c, row[c] ?? null])));
      return { totalSize: found.length, records };
    },
    room: () => left.room,
    lookupsOf: () => [],
    held: (row, field) => {
      if (field === 'Description') asked.push(`look ${String(row.Id)}`);
      const text = String(row[field] ?? '');
      const found: MaskingFoundAs[] = [
        ...(text.includes('jeanne@corp-sample.test') ? ['email' as const] : []),
        ...(text.includes('Jeanne Martinez') ? ['name' as const] : []),
      ];
      return { found, doubt: text.includes('mark stone') };
    },
    idsShown: 1,
  });
  return { asked, look };
}

const masked: MaskedAndRead[] = [{ objectApiName: 'Contact', ids: [CONTACT, OTHER] }];

describe('readTied', () => {
  it('says how many tasks, cases and emails still hold a value, object by object and field by field', async () => {
    const org = orgOf({
      Task: [
        { Id: '00T1', WhoId: CONTACT, Description: 'Call Jeanne Martinez' },
        { Id: '00T2', WhoId: OTHER, Description: 'write to jeanne@corp-sample.test' },
        { Id: '00T3', WhoId: OTHER, Subject: 'Send the quote' },
        { Id: '00T4', WhoId: '00Q000000000001AAA', Description: 'Jeanne Martinez' },
      ],
      Case: [{ Id: '5001', ContactId: CONTACT, SuppliedEmail: 'jeanne@corp-sample.test' }],
    });

    expect(await readTied(org.look(masked))).toEqual([
      {
        objectApiName: 'Task',
        read: 3,
        holding: 2,
        fields: [
          { fieldApiName: 'Description', as: 'name', records: 1, ids: ['00T1'] },
          { fieldApiName: 'Description', as: 'email', records: 1, ids: ['00T2'] },
        ],
      },
      {
        objectApiName: 'Case',
        read: 1,
        holding: 1,
        fields: [{ fieldApiName: 'SuppliedEmail', as: 'email', records: 1, ids: ['5001'] }],
      },
    ]);
  });

  it('finds an email by its relations, by its case and by its task, and counts it once', async () => {
    const org = orgOf({
      Task: [{ Id: '00T1', WhoId: CONTACT }],
      Case: [{ Id: '5001', ContactId: CONTACT }],
      EmailMessageRelation: [
        {
          Id: '0Mr1',
          RelationId: CONTACT,
          EmailMessageId: '02s1',
          RelationAddress: 'jeanne@corp-sample.test',
        },
      ],
      EmailMessage: [
        { Id: '02s1', ParentId: '5001', ActivityId: '00T1', ToAddress: 'jeanne@corp-sample.test' },
        { Id: '02s2', ParentId: '5001', TextBody: 'Jeanne Martinez wrote' },
        { Id: '02s3', ActivityId: '00T1', TextBody: 'Hello' },
        { Id: '02s4', TextBody: 'Jeanne Martinez' },
      ],
    });

    const [, , relations, emails] = await readTied(org.look(masked));

    expect(relations).toEqual({
      objectApiName: 'EmailMessageRelation',
      read: 1,
      holding: 1,
      fields: [{ fieldApiName: 'RelationAddress', as: 'email', records: 1, ids: ['0Mr1'] }],
      neverChanged: true,
    });
    expect(emails).toMatchObject({
      objectApiName: 'EmailMessage',
      read: 3,
      holding: 2,
      neverChanged: true,
    });
  });

  it('reads the activities that name one of them beside another, where the org shares activities', async () => {
    const org = orgOf({
      TaskRelation: [{ Id: '0RT1', RelationId: OTHER, TaskId: '00T9' }],
      Task: [{ Id: '00T9', WhoId: '003000000000009AAA', Description: 'Jeanne Martinez' }].map(
        (row) => ({ ...row, Id: '00T9' }),
      ),
    });
    const described = {
      childRelationships: [
        { childSObject: 'TaskRelation', field: 'RelationId' },
        { childSObject: 'Task', field: 'WhoId' },
      ],
    };

    const [task] = await readTied(org.look([{ ...masked[0]!, described }]));

    expect(task).toMatchObject({ objectApiName: 'Task', read: 1, holding: 1 });

    // Refused, or past the bound, those it names besides are not known: said of the tasks, and
    // of the emails they would have led to.
    const email = { childSObject: 'EmailMessage', field: 'FromId' };
    const childRelationships = [...described.childRelationships, email];
    const refused = org.look([{ ...masked[0]!, described: { childRelationships } }]);
    const withoutThem = await readTied({
      ...refused,
      query: (soql) =>
        soql.includes('FROM TaskRelation')
          ? Promise.reject(Object.assign(new Error('no'), { errorCode: 'INSUFFICIENT_ACCESS' }))
          : refused.query(soql),
    });
    expect(withoutThem.map((one) => [one.objectApiName, one.read, one.unread])).toEqual([
      ['Task', 0, 'INSUFFICIENT_ACCESS'],
      ['EmailMessage', 0, 'INSUFFICIENT_ACCESS'],
    ]);
  });

  it('follows the pages of a statement to its last record', async () => {
    const tasks = Array.from({ length: 5 }, (_, i) => ({
      Id: `00T${i}`,
      WhoId: CONTACT,
      Description: 'Jeanne Martinez',
    }));
    const org = orgOf({ Task: tasks }, { page: 2 });

    const [task] = await readTied(org.look(masked));

    expect(task).toMatchObject({ read: 5, holding: 5 });
    expect(task!.fields[0]!.ids).toHaveLength(1);
  });

  it('looks at the records of a page before it asks for the next: none waits in memory for the last', async () => {
    const tasks = [0, 1, 2, 3].map((i) => ({ Id: `00T${i}`, WhoId: CONTACT }));
    const org = orgOf({ Task: tasks }, { page: 2 });

    await readTied(org.look(masked));

    const steps = org.asked.filter((step) => /^look | FROM Task /.test(step));
    expect(steps.map((step) => step.replace(/^SELECT.*Id > '(\w+)'.*$/, 'after $1'))).toEqual([
      expect.stringMatching(/^SELECT /),
      'look 00T0',
      'look 00T1',
      'after 00T1',
      'look 00T2',
      'look 00T3',
    ]);
  });

  it('reads the other columns of a wide object for the records of each page, and looks at them whole', async () => {
    const wide = Array.from({ length: 450 }, (_, i) => ({ name: `Note${i}__c`, type: 'textarea' }));
    const tasks = [0, 1, 2].map((i) => ({
      Id: `00T${i}`,
      WhoId: CONTACT,
      Note449__c: 'Jeanne Martinez',
    }));
    const org = orgOf({ Task: tasks }, { page: 2 });
    const look = org.look(masked);

    const [task] = await readTied({
      ...look,
      describe: async (name) => ({
        name,
        fields: name === 'Task' ? [...FIELDS.Task!, ...wide] : (FIELDS[name] ?? []),
      }),
      held: (row, field, described) => {
        if (field === 'Description') expect(row).toHaveProperty('Note449__c', 'Jeanne Martinez');
        return look.held(row, field, described);
      },
    });

    expect(task).toMatchObject({
      read: 3,
      holding: 3,
      fields: [{ fieldApiName: 'Note449__c', as: 'name', records: 3 }],
    });
    // The second page is asked for once the first was looked at, its other columns by its Ids.
    const second = org.asked.findIndex((step) => /Description.* AND Id > '00T1'/.test(step));
    expect(org.asked.slice(0, second)).toContain('look 00T1');
    expect(org.asked.slice(0, second).join()).toMatch(/Note449__c.* AND Id <= '00T1'/);
  });

  it('reads the emails, the cases and the tasks of nothing it masks itself', async () => {
    const org = orgOf({ Task: [{ Id: '00T1', WhoId: CONTACT, Description: 'Jeanne Martinez' }] });

    const tied = await readTied(org.look([...masked, { objectApiName: 'Task', ids: ['00T1'] }]));

    expect(tied).toEqual([]);
    expect(org.asked.some((soql) => / FROM Task /.test(soql))).toBe(false);
  });

  it('reads the emails sent or received beside the drafts a masking of the emails wrote alone', async () => {
    const org = orgOf({
      EmailMessage: [
        { Id: '02s1', ActivityId: null, ToAddress: 'jeanne@corp-sample.test' },
        { Id: '02s2', ToAddress: 'jeanne@corp-sample.test' },
      ],
      EmailMessageRelation: ['02s1', '02s2'].map((EmailMessageId, n) => ({
        Id: `0Mr${n}`,
        RelationId: CONTACT,
        EmailMessageId,
      })),
    });
    const drafts = { objectApiName: 'EmailMessage', ids: ['02s2'] };

    const tied = await readTied(org.look([...masked, drafts]));

    expect(tied.find((one) => one.objectApiName === 'EmailMessage')).toMatchObject({
      read: 1,
      holding: 1,
      neverChanged: true,
      fields: [{ fieldApiName: 'ToAddress', as: 'email', records: 1, ids: ['02s1'] }],
    });
  });

  it('says what the bound of requests left unread, and what the org refused, never that it holds nothing', async () => {
    const rows = {
      Task: [{ Id: '00T1', WhoId: CONTACT, Description: 'Jeanne Martinez' }],
      Case: [{ Id: '5001', ContactId: CONTACT, Subject: 'Jeanne Martinez' }],
    };
    // A describe and a read of the tasks, then no more.
    const short = await readTied(orgOf(rows, { room: 2 }).look(masked));
    expect(short.map((one) => [one.objectApiName, one.read, one.unread])).toEqual([
      ['Task', 1, undefined],
      ['Event', 0, 'MAX_REQUESTS'],
      ['Case', 0, 'MAX_REQUESTS'],
      ['EmailMessageRelation', 0, 'MAX_REQUESTS'],
      ['EmailMessage', 0, 'MAX_REQUESTS'],
    ]);

    const org = orgOf(rows).look(masked);
    const refused = await readTied({
      ...org,
      describe: (name) =>
        name === 'Case'
          ? Promise.reject(Object.assign(new Error('no'), { errorCode: 'INSUFFICIENT_ACCESS' }))
          : org.describe(name),
    });
    expect(refused.find((one) => one.objectApiName === 'Case')).toEqual({
      objectApiName: 'Case',
      read: 0,
      holding: 0,
      fields: [],
      unread: 'INSUFFICIENT_ACCESS',
    });
  });

  it('says apart what the org did not answer, which it may once asked again, and of the emails found by it', async () => {
    const dropped = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
    const org = orgOf({
      Task: [{ Id: '00T1', WhoId: CONTACT }],
      EmailMessage: [{ Id: '02s1', ActivityId: '00T1', TextBody: 'Hello' }],
    }).look(masked);

    const tied = await readTied({
      ...org,
      describe: (name) => (name === 'Task' ? Promise.reject(dropped) : org.describe(name)),
    });

    const short = tied.filter((one) => one.unread !== undefined);
    expect(short.map((one) => [one.objectApiName, one.unread, one.mayPass])).toEqual([
      ['Task', 'ECONNRESET', true],
      ['EmailMessage', 'ECONNRESET', true],
    ]);
  });

  it.each(['Case', 'EmailMessageRelation', 'Task'])(
    'says that emails may be missing when the org refused the records of %s they are found by',
    async (short) => {
      const org = orgOf({
        EmailMessage: [{ Id: '02s1', ActivityId: '00T1', TextBody: 'Hello' }],
        Task: [{ Id: '00T1', WhoId: CONTACT }],
      }).look(masked);
      const tied = await readTied({
        ...org,
        describe: (name) =>
          name === short
            ? Promise.reject(Object.assign(new Error('no'), { errorCode: 'INSUFFICIENT_ACCESS' }))
            : org.describe(name),
      });
      expect(tied.find((one) => one.objectApiName === 'EmailMessage')).toMatchObject({
        read: short === 'Task' ? 0 : 1,
        unread: 'INSUFFICIENT_ACCESS',
      });
    },
  );

  it('says nothing of the emails of an org that has none, which the describe of the contacts lists none of', async () => {
    const org = orgOf({}).look(masked);
    const noEmails: TiedLook['describe'] = (name) =>
      name.startsWith('Email')
        ? Promise.reject(Object.assign(new Error('none'), { errorCode: 'NOT_FOUND' }))
        : org.describe(name);
    const with_ = (...children: string[]): TiedLook => ({
      ...org,
      describe: noEmails,
      masked: [
        {
          ...masked[0]!,
          described: {
            childRelationships: ['Task', ...children].map((childSObject) => ({
              childSObject,
              field: 'WhoId',
            })),
          },
        },
      ],
    });

    expect(await readTied(with_())).toEqual([]);
    // Nor when the cases they would be found by were refused.
    const noCases: TiedLook['describe'] = (name) =>
      name === 'Case'
        ? Promise.reject(Object.assign(new Error('no'), { errorCode: 'INSUFFICIENT_ACCESS' }))
        : noEmails(name);
    expect(await readTied({ ...with_(), describe: noCases })).toMatchObject([
      { objectApiName: 'Case', unread: 'INSUFFICIENT_ACCESS' },
    ]);
    // One the org has and the user may not read is said.
    expect(await readTied(with_('EmailMessage', 'EmailMessageRelation'))).toMatchObject([
      { objectApiName: 'EmailMessageRelation', unread: 'NOT_FOUND' },
      { objectApiName: 'EmailMessage', unread: 'NOT_FOUND' },
    ]);
  });

  it('says apart the words that may be a name, on a text that holds none', async () => {
    const org = orgOf({
      Task: [{ Id: '00T1', WhoId: CONTACT, Description: 'please mark stone as delivered' }],
    });

    expect(await readTied(org.look(masked))).toEqual([
      {
        objectApiName: 'Task',
        read: 1,
        holding: 0,
        fields: [],
        toReadAgain: [{ fieldApiName: 'Description', as: 'words', records: 1, ids: ['00T1'] }],
      },
    ]);
  });
});

describe('tiedRequests', () => {
  it('announces at least what the read sends, in batches of two hundred', async () => {
    const ids = Array.from({ length: 450 }, (_, i) => `003${String(i).padStart(15, '0')}`);
    const org = orgOf({
      Task: ids.slice(0, 300).map((id, i) => ({ Id: `00T${1000 + i}`, WhoId: id })),
      Case: ids.slice(0, 30).map((id, i) => ({ Id: `500${1000 + i}`, ContactId: id })),
      EmailMessageRelation: ids.slice(0, 10).map((id, i) => ({
        Id: `0Mr${1000 + i}`,
        RelationId: id,
        EmailMessageId: `02s${1000 + i}`,
      })),
    });
    const counts = [
      { objectApiName: 'Task', records: 300 },
      { objectApiName: 'Case', records: 30 },
      { objectApiName: 'EmailMessage', records: 10 },
    ];

    await readTied(org.look([{ objectApiName: 'Contact', ids }]));

    const announced = tiedRequests([{ objectApiName: 'Contact', rows: 450 }], counts);
    expect(announced).toBe(org.asked.filter((step) => !step.startsWith('look ')).length);
  });

  it('announces nothing where no object is tied', () => {
    expect(tiedRequests([{ objectApiName: 'Visit__c', rows: 1_000 }], [])).toBe(0);
  });
});

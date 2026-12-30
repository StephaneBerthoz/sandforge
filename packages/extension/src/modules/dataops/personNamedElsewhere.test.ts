import { describe, expect, it, vi } from 'vitest';

import {
  LINES_READ,
  PersonNamedElsewhere,
  POSTS_READ,
  type ElsewhereOrg,
} from './personNamedElsewhere.js';
import type { PreparedErasure } from './SubjectErasure.js';

type Row = Record<string, unknown>;

const JANE = '003000000000001AAA';
const JOHN = '003000000000002AAA';
/** Someone else who is called Jane Doe too. */
const NAMESAKE = '003000000000003AAA';
const AT = '2026-11-05T09:00:00.000+0000';

let next = 0;
const idOf = (prefix: string): string => `${prefix}${String(++next).padStart(12, '0')}AAA`;

/** The two lines a history writes of a lookup that changed: its Ids, then its names. */
function moved(
  parent: Row,
  Field: string,
  [before, after]: [string, string],
  names: Record<string, string> = {
    [JANE]: 'Jane Doe',
    [JOHN]: 'John Roe',
    [NAMESAKE]: 'Jane Doe',
  },
  CreatedDate = AT,
): Row[] {
  return [
    { Id: idOf('017'), ...parent, Field, CreatedDate, OldValue: before, NewValue: after },
    {
      ...{ Id: idOf('017'), ...parent, Field, CreatedDate },
      ...{ OldValue: names[before], NewValue: names[after] },
    },
  ];
}

/** A post that says the changes of one save, each a field, its value before and the one after. */
const postOf = (changes: Array<[string, string, string]>, CommentCount = 0): Row => ({
  Id: idOf('0D5'),
  CommentCount,
  FeedTrackedChanges: {
    records: changes.map(([FieldName, OldValue, NewValue]) => ({ FieldName, OldValue, NewValue })),
  },
});
const post = (field: string, before: string, after: string, comments = 0): Row =>
  postOf([[field, before, after]], comments);

const nameField = {
  name: 'Name',
  label: 'Name',
  type: 'string',
  nameField: true,
  filterable: true,
};
const CONTACT = {
  ...{ name: 'Contact', label: 'Contact', fields: [nameField] },
  childRelationships: [
    { childSObject: 'Case', field: 'ContactId' },
    { childSObject: 'Account', field: 'Primary_Contact__c' },
    { childSObject: 'Visit__c', field: 'Met__c' },
    { childSObject: 'CampaignMember', field: 'ContactId' },
    { childSObject: 'CaseHistory', field: 'ContactId' },
  ],
};
const GLOBAL = [
  { name: 'Case', feedEnabled: true },
  ...['CaseHistory', 'CaseFeed', 'AccountHistory', 'AccountFeed', 'Visit__History'].map((name) => ({
    name,
  })),
  // Kept in no feed: the org does not follow it now.
  { name: 'Account', feedEnabled: false },
  { name: 'Visit__c', feedEnabled: false },
  { name: 'CampaignMember', feedEnabled: false },
];

/** The fields a describe lists, by their names. */
const columns = (...names: string[]): Row[] => names.map((name) => ({ name }));

/** An org of tables, each read answered by the object it is from, the last rows first. */
function orgOf(
  tables: Record<string, Row[]>,
  {
    describes = {},
    refuses = {},
    deletable = true,
  }: {
    describes?: Record<string, object>;
    refuses?: Record<string, string>;
    deletable?: boolean;
  } = {},
) {
  const soql: string[] = [];
  const org: ElsewhereOrg = {
    describe: async (name) => ({ Contact: CONTACT, ...describes })[name] ?? { name, deletable },
    describeGlobal: vi.fn(async () => ({ sobjects: GLOBAL })),
    rows: async (statement) => {
      soql.push(statement);
      const from = /\) FROM (\w+)|^SELECT [^(]* FROM (\w+)/.exec(statement);
      const name = from?.[1] ?? from?.[2] ?? '';
      if (refuses[name]) throw new Error(refuses[name]);
      const names = [...(/Field IN \(([^)]*)\)/.exec(statement)?.[1].matchAll(/'(\w+)'/g) ?? [])];
      const before = /Id < '(\w+)'/.exec(statement)?.[1];
      return (tables[name] ?? [])
        .filter((row) => names.length === 0 || names.some(([, one]) => one === row.Field))
        .filter((row) => before === undefined || String(row.Id) < before)
        .sort((a, b) => (String(a.Id) < String(b.Id) ? 1 : -1))
        .slice(0, Number(/LIMIT (\d+)/.exec(statement)?.[1] ?? Infinity));
    },
    destroy: vi.fn(async (name: string, ids: string[]) => {
      const rows = name === 'FeedItem' ? tables.CaseFeed : tables[name];
      return ids.map((id) => {
        rows.splice(
          rows.findIndex((row) => row.Id === id),
          1,
        );
        return { id, success: true };
      });
    }),
  };
  return { org, soql, tables };
}

const inPlace = (fields: string[], ids = [JANE]): PreparedErasure =>
  ({
    objectApiName: 'Contact',
    plan: { objectApiName: 'Contact', label: 'Contact', records: ids.length },
    records: ids.map((Id) => ({ Id })),
    erased: fields.map((name) => ({ field: { name }, method: 'fake' })),
  }) as never;
const deleted = (ids = [JANE]): PreparedErasure =>
  ({ objectApiName: 'Contact', plan: { objectApiName: 'Contact', records: 1 }, ids }) as never;

const PEOPLE = [
  { Id: JANE, Name: 'Jane Doe' },
  { Id: JOHN, Name: 'John Roe' },
];
const never = { stop: (): boolean => false };

describe('PersonNamedElsewhere', () => {
  it('finds the lines and the posts that say a lookup pointed at the person, once it points at someone else', async () => {
    const hers = moved({ CaseId: 'case-1' }, 'Contact', [JANE, JOHN]);
    const others = moved({ CaseId: 'case-2' }, 'Contact', [JOHN, NAMESAKE]);
    const visit = moved({ ParentId: 'visit-1' }, 'Met__c', [JOHN, JANE]);
    const { org, soql, tables } = orgOf({
      Contact: PEOPLE,
      CaseHistory: [...hers, ...others],
      Visit__History: visit,
      CaseFeed: [
        post('Case.Contact', 'Jane Doe', 'John Roe'),
        post('Case.Status', 'New', 'Closed'),
        // Said by its Ids, it is another Jane Doe's.
        post('Case.ContactId', NAMESAKE, JOHN),
      ],
    });

    const elsewhere = await PersonNamedElsewhere.read(org, [inPlace(['FirstName', 'LastName'])]);

    expect(elsewhere.said).toEqual([
      {
        ...{ objectApiName: 'Case', historyObject: 'CaseHistory', elsewhere: true },
        ...{ trackedFields: ['ContactId'], rows: 2, deletable: true },
      },
      {
        ...{ objectApiName: 'Case', historyObject: 'CaseFeed', elsewhere: true, feed: true },
        // It holds no Id: someone else may be called so.
        ...{ trackedFields: ['ContactId'], rows: 1, byNameAlone: 1, deletable: true },
      },
      {
        ...{ objectApiName: 'Visit__c', historyObject: 'Visit__History', elsewhere: true },
        ...{ trackedFields: ['Met__c'], rows: 2, deletable: true },
      },
    ]);
    expect(JSON.stringify(elsewhere.said)).not.toMatch(/Jane|Doe|003/);
    // Asked of what keeps a history or a feed alone, by the names a change goes under.
    expect(soql).toHaveLength(5);
    expect(soql).toEqual(
      expect.arrayContaining([
        'SELECT Id, CaseId, Field, OldValue, NewValue, CreatedDate FROM CaseHistory ' +
          `WHERE Field IN ('ContactId', 'Contact') ORDER BY Id DESC LIMIT ${LINES_READ}`,
        expect.stringContaining("FROM CaseFeed WHERE Type = 'TrackedChange' ORDER BY Id DESC"),
        expect.stringContaining("FROM AccountHistory WHERE Field IN ('Primary_Contact__c')"),
        expect.stringContaining(
          'SELECT Id, ParentId, Field, OldValue, NewValue, CreatedDate FROM Visit__History',
        ),
      ]),
    );

    // Nothing goes before the person did.
    await elsewhere.delete(never);
    expect(org.destroy).not.toHaveBeenCalled();
    elsewhere.add('Contact', [JANE]);
    await elsewhere.delete(never);

    expect(tables.CaseHistory).toEqual(others);
    expect(tables.Visit__History).toEqual([]);
    expect(tables.CaseFeed).toHaveLength(2);
    expect(elsewhere.result()).toEqual([
      {
        ...{ objectApiName: 'Case', historyObject: 'CaseHistory', elsewhere: true },
        ...{ trackedFields: ['ContactId'], deleted: 2, refused: 0, left: 0 },
      },
      {
        ...{ objectApiName: 'Case', historyObject: 'CaseFeed', elsewhere: true, feed: true },
        ...{ trackedFields: ['ContactId'], deleted: 1, refused: 0, left: 0 },
      },
      expect.objectContaining({ historyObject: 'Visit__History', deleted: 2 }),
    ]);
  });

  it('takes a change with no Id beside it by its name', async () => {
    const [, names] = moved({ AccountId: 'a' }, 'Primary_Contact__c', [JANE, JOHN]);
    const { org } = orgOf({ Contact: PEOPLE, AccountHistory: [names] });

    const elsewhere = await PersonNamedElsewhere.read(org, [deleted()]);

    expect(elsewhere.said).toMatchObject([
      { historyObject: 'AccountHistory', rows: 1, byNameAlone: 1 },
    ]);
  });

  it('leaves the post about someone else of the same name, whose Id it holds beside the names', async () => {
    const [ofNamesake, ofJane, nameAlone] = [
      postOf([
        ['Case.ContactId', NAMESAKE, JOHN],
        ['Case.Contact', 'Jane Doe', 'John Roe'],
      ]),
      postOf([
        ['Case.Contact', 'Jane Doe', 'John Roe'],
        ['Case.ContactId', JANE, JOHN],
      ]),
      // Another lookup's Id says nothing of this one's name.
      postOf([
        ['Case.ParentId', '500000000000001AAA', '500000000000002AAA'],
        ['Case.Contact', 'John Roe', 'Jane Doe'],
      ]),
    ];
    const { org, tables } = orgOf({
      Contact: PEOPLE,
      CaseFeed: [ofNamesake, ofJane, nameAlone],
    });

    const elsewhere = await PersonNamedElsewhere.read(org, [deleted()]);
    expect(elsewhere.said).toMatchObject([{ feed: true, rows: 2, byNameAlone: 1 }]);
    elsewhere.add('Contact', [JANE]);
    await elsewhere.delete(never);

    expect(tables.CaseFeed).toEqual([ofNamesake]);
    expect(elsewhere.result()).toMatchObject([{ deleted: 2, left: 0 }]);
  });

  it('says what an erasure not asked to delete them leaves, of those it erased', async () => {
    const { org } = orgOf({
      Contact: PEOPLE,
      CaseHistory: [
        ...moved({ CaseId: 'case-1' }, 'Contact', [JANE, NAMESAKE]),
        ...moved({ CaseId: 'case-2' }, 'Contact', [JOHN, NAMESAKE]),
      ],
    });
    const elsewhere = await PersonNamedElsewhere.read(org, [deleted([JANE, JOHN])]);
    expect(elsewhere.said).toMatchObject([{ rows: 4 }]);

    elsewhere.add('Contact', [JANE]);

    expect(elsewhere.result()).toEqual([
      {
        ...{ objectApiName: 'Case', historyObject: 'CaseHistory', elsewhere: true },
        ...{ trackedFields: ['ContactId'], left: 2 },
      },
    ]);
  });

  it('keeps a post people commented on unless asked, and says it', async () => {
    const tables = (): Record<string, Row[]> => ({
      Contact: PEOPLE,
      CaseFeed: [
        post('Case.Contact', 'Jane Doe', 'John Roe', 3),
        post('Case.Contact', 'John Roe', 'Jane Doe'),
      ],
    });
    const kept = await PersonNamedElsewhere.read(orgOf(tables()).org, [deleted()]);
    expect(kept.said).toMatchObject([{ rows: 2, commented: 1 }]);
    kept.add('Contact', [JANE]);
    await kept.delete(never);
    expect(kept.result()).toMatchObject([{ deleted: 1, left: 1, commented: 1 }]);

    const gone = await PersonNamedElsewhere.read(orgOf(tables()).org, [deleted()]);
    gone.add('Contact', [JANE]);
    await gone.delete({ ...never, commented: true });
    expect(gone.result()).toMatchObject([{ deleted: 2, left: 0, commentsDeleted: 3 }]);
  });

  it('keeps a post people commented on once the erasure had read it, and says it', async () => {
    const commented = post('Case.Contact', 'Jane Doe', 'John Roe');
    const { org, tables } = orgOf({
      Contact: PEOPLE,
      CaseFeed: [commented, post('Case.Contact', 'John Roe', 'Jane Doe')],
    });
    const found = await PersonNamedElsewhere.read(org, [deleted()]);
    expect(found.said).toMatchObject([{ rows: 2 }]);
    found.add('Contact', [JANE]);
    // As the erasure deletes the records: minutes, on a person of many.
    commented.CommentCount = 1;

    await found.delete(never);

    expect(tables.CaseFeed).toEqual([commented]);
    expect(found.result()).toMatchObject([{ deleted: 1, refused: 0, left: 1, commented: 1 }]);
  });

  it('deletes no post whose comments the org no longer tells, and says why', async () => {
    const { org, tables } = orgOf({
      Contact: PEOPLE,
      CaseFeed: [post('Case.Contact', 'Jane Doe', 'John Roe')],
    });
    const found = await PersonNamedElsewhere.read(org, [deleted()]);
    found.add('Contact', [JANE]);
    const rows = org.rows;
    org.rows = async (statement) => {
      if (statement.includes('Id IN (')) throw new Error('The feed cannot be read.');
      return rows(statement);
    };

    await found.delete(never);

    expect(tables.CaseFeed).toHaveLength(1);
    expect(found.result()).toMatchObject([
      { deleted: 0, refused: 1, left: 1, unread: 'The feed cannot be read.' },
    ]);
  });

  it('finds a person account by the contact it is', async () => {
    const [account, contact] = ['001000000000001AAA', '003000000000009AAA'];
    const { org } = orgOf(
      {
        Account: [{ Id: account, Name: 'Jane Doe', PersonContactId: contact }],
        CaseHistory: moved({ CaseId: 'case-1' }, 'Contact', [contact, JOHN], {
          [contact]: 'Jane Doe',
          [JOHN]: 'John Roe',
        }),
      },
      {
        describes: {
          Account: {
            ...{ name: 'Account', label: 'Account', childRelationships: [] },
            fields: [nameField, { name: 'PersonContactId', label: 'Contact', type: 'reference' }],
          },
        },
      },
    );
    const elsewhere = await PersonNamedElsewhere.read(org, [
      { ...deleted([account]), objectApiName: 'Account' },
    ]);
    elsewhere.add('Account', [account]);
    expect(elsewhere.result()).toMatchObject([{ historyObject: 'CaseHistory', left: 2 }]);
  });

  it('neither asks nor names what is called a history and keeps no change of a field', async () => {
    // Every org has the two, and a contact is what both may be of.
    const pointed = [
      { childSObject: 'ProcessInstance', field: 'TargetObjectId' },
      { childSObject: 'RecordAction', field: 'RecordId' },
    ];
    const { org, soql } = orgOf(
      { Contact: PEOPLE, CaseHistory: moved({ CaseId: 'c' }, 'Contact', [JANE, JOHN]) },
      {
        describes: {
          Contact: { ...CONTACT, childRelationships: [...CONTACT.childRelationships, ...pointed] },
          ProcessInstanceHistory: {
            ...{ name: 'ProcessInstanceHistory', queryable: false, deletable: false },
            fields: columns('Id', 'ProcessInstanceId', 'StepStatus', 'Comments'),
          },
          RecordActionHistory: {
            ...{ name: 'RecordActionHistory', queryable: true, deletable: false },
            fields: columns('Id', 'ParentRecordId', 'State', 'ActionDefinitionApiName'),
          },
          CaseHistory: {
            ...{ name: 'CaseHistory', queryable: true, deletable: true },
            fields: columns('Id', 'CaseId', 'Field', 'OldValue', 'NewValue', 'CreatedDate'),
          },
        },
        refuses: {
          ProcessInstanceHistory:
            'INVALID_TYPE_FOR_OPERATION: entity type ProcessInstanceHistory does not support query',
          RecordActionHistory: "INVALID_FIELD: No such column 'Field' on entity",
        },
      },
    );
    const sobjects = ['ProcessInstance', 'RecordAction'].flatMap((name) => [
      { name },
      { name: `${name}History` },
    ]);
    vi.mocked(org.describeGlobal).mockResolvedValue({ sobjects: [...GLOBAL, ...sobjects] });

    const elsewhere = await PersonNamedElsewhere.read(org, [deleted()]);

    expect(elsewhere.said).toMatchObject([{ historyObject: 'CaseHistory', rows: 2 }]);
    expect(elsewhere.said).toHaveLength(1);
    expect(soql.join('\n')).not.toMatch(/ProcessInstance|RecordAction/);
  });

  describe('of an opportunity, whose stages have a history beside that of its fields', () => {
    const stages = columns('Id', 'OpportunityId', 'StageName', 'Amount', 'CreatedDate');
    const changes = columns('Id', 'OpportunityId', 'Field', 'OldValue', 'NewValue', 'CreatedDate');
    /** An org that lists both, in this order, `fields` the describe of the second. */
    const listingBoth = (fields: () => Row[]) => {
      const pointed = { childSObject: 'Opportunity', field: 'ContactId' };
      const built = orgOf(
        {
          Contact: PEOPLE,
          OpportunityFieldHistory: moved({ OpportunityId: 'o' }, 'Contact', [JANE, JOHN]),
        },
        {
          describes: {
            Contact: { ...CONTACT, childRelationships: [pointed] },
            OpportunityHistory: { name: 'OpportunityHistory', deletable: false, fields: stages },
          },
          refuses: { OpportunityHistory: "INVALID_FIELD: No such column 'Field' on entity" },
        },
      );
      const describeOf = built.org.describe;
      built.org.describe = async (name) =>
        name === 'OpportunityFieldHistory'
          ? { name, queryable: true, deletable: true, fields: fields() }
          : describeOf(name);
      vi.mocked(built.org.describeGlobal).mockResolvedValue({
        sobjects: ['Opportunity', 'OpportunityHistory', 'OpportunityFieldHistory'].map((name) => ({
          name,
        })),
      });
      return built;
    };

    it('finds and deletes the lines of its fields that name the person', async () => {
      const { org, soql, tables } = listingBoth(() => changes);

      const elsewhere = await PersonNamedElsewhere.read(org, [deleted()]);
      expect(elsewhere.said).toEqual([
        {
          ...{ objectApiName: 'Opportunity', historyObject: 'OpportunityFieldHistory' },
          ...{ elsewhere: true, trackedFields: ['ContactId'], rows: 2, deletable: true },
        },
      ]);
      expect(soql.join('\n')).not.toContain('FROM OpportunityHistory');

      elsewhere.add('Contact', [JANE]);
      await elsewhere.delete(never);
      expect(tables.OpportunityFieldHistory).toEqual([]);
      expect(elsewhere.result()).toMatchObject([{ deleted: 2, refused: 0, left: 0 }]);
    });

    it('says the history of its fields was not read when the org would not describe it', async () => {
      const { org } = listingBoth(() => {
        throw new Error('SERVER_UNAVAILABLE');
      });
      const elsewhere = await PersonNamedElsewhere.read(org, [deleted()]);
      expect(elsewhere.said).toMatchObject([
        { historyObject: 'OpportunityFieldHistory', unread: 'SERVER_UNAVAILABLE' },
      ]);
    });
  });

  it.each([
    [
      'the org reads in no statement',
      { queryable: false, fields: ['CaseId', 'Field', 'OldValue', 'NewValue'] },
      'INVALID_TYPE_FOR_OPERATION: entity type CaseHistory does not support query',
    ],
    [
      'names its record by a column of another name',
      { queryable: true, fields: ['RecordKey', 'Field', 'OldValue', 'NewValue'] },
      "INVALID_FIELD: No such column 'CaseId' on entity 'CaseHistory'",
    ],
  ])('says a history of fields that %s was not read', async (_, { queryable, fields }, refusal) => {
    const { org } = orgOf(
      { Contact: PEOPLE },
      {
        describes: {
          CaseHistory: { name: 'CaseHistory', queryable, fields: columns('Id', ...fields) },
        },
        refuses: { CaseHistory: refusal },
      },
    );
    const elsewhere = await PersonNamedElsewhere.read(org, [deleted()]);
    expect(elsewhere.said).toMatchObject([{ historyObject: 'CaseHistory', unread: refusal }]);
  });

  it('reads a history by the column its describe gives its record', async () => {
    const { org, soql } = orgOf(
      {
        Contact: PEOPLE,
        AccountHistory: moved({ ParentId: 'a' }, 'Primary_Contact__c', [JANE, JOHN]),
      },
      {
        describes: {
          AccountHistory: {
            ...{ name: 'AccountHistory', queryable: true, deletable: true },
            fields: columns('Id', 'ParentId', 'Field', 'OldValue', 'NewValue', 'CreatedDate'),
          },
        },
      },
    );
    const elsewhere = await PersonNamedElsewhere.read(org, [deleted()]);
    expect(elsewhere.said).toMatchObject([{ historyObject: 'AccountHistory', rows: 2 }]);
    expect(soql.find((one) => one.includes('AccountHistory'))).toMatch(/^SELECT Id, ParentId, /);
  });

  it('says a history the org would not describe was not read', async () => {
    const { org } = orgOf({ Contact: PEOPLE });
    const describeOf = org.describe;
    org.describe = async (name) => {
      if (name === 'CaseHistory') throw new Error('SERVER_UNAVAILABLE');
      return describeOf(name);
    };
    const elsewhere = await PersonNamedElsewhere.read(org, [deleted()]);
    expect(elsewhere.said).toMatchObject([
      { historyObject: 'CaseHistory', deletable: false, unread: 'SERVER_UNAVAILABLE' },
    ]);
  });

  it('asks nothing of an erasure that leaves the name, or was refused', async () => {
    const { org, soql } = orgOf({ Contact: PEOPLE });
    const refused = { ...deleted(), plan: { refused: 'No right.' } } as never;
    const elsewhere = await PersonNamedElsewhere.read(org, [inPlace(['Email']), refused]);
    expect([elsewhere.said, elsewhere.result(), soql]).toEqual([[], [], []]);
    expect(org.describeGlobal).not.toHaveBeenCalled();
  });

  it('says what the org would not read or delete, and goes on with the rest', async () => {
    const tables = {
      Contact: PEOPLE,
      Visit__History: moved({ ParentId: 'visit-1' }, 'Met__c', [JOHN, JANE]),
    };
    const { org } = orgOf(tables, { refuses: { CaseHistory: 'QUERY_TIMEOUT' } });
    vi.mocked(org.destroy).mockImplementation(async (_name, ids) => [
      { success: false, errors: [{ message: 'No right.' }] },
      ...ids.slice(1).map((id) => ({ id, success: true })),
    ]);
    const elsewhere = await PersonNamedElsewhere.read(org, [deleted()]);
    expect(elsewhere.said).toMatchObject([
      { historyObject: 'CaseHistory', deletable: false, unread: 'QUERY_TIMEOUT' },
      { historyObject: 'Visit__History', rows: 2 },
    ]);
    elsewhere.add('Contact', [JANE]);
    await elsewhere.delete(never);
    expect(elsewhere.result()).toMatchObject([
      { historyObject: 'Visit__History', deleted: 1, refused: 1, left: 1, unread: 'No right.' },
      { historyObject: 'CaseHistory', unread: 'QUERY_TIMEOUT' },
    ]);

    vi.mocked(org.describeGlobal).mockRejectedValue(new Error('SERVER_UNAVAILABLE'));
    const blind = await PersonNamedElsewhere.read(org, [deleted()]);
    expect(blind.said).toMatchObject([{ objectApiName: 'Contact', unread: 'SERVER_UNAVAILABLE' }]);
  });

  it('reads the last posts of a feed, page after page, and says at least past them', async () => {
    const { org, soql } = orgOf({
      Contact: PEOPLE,
      CaseFeed: Array.from({ length: POSTS_READ + 1 }, () =>
        post('Case.Contact', 'Jane Doe', 'John Roe'),
      ),
    });
    const elsewhere = await PersonNamedElsewhere.read(org, [deleted()]);
    expect(elsewhere.said).toMatchObject([{ feed: true, rows: POSTS_READ, atLeast: true }]);
    expect(soql.filter((one) => one.includes('CaseFeed'))).toHaveLength(5);
  });

  it('stops before its next call once cancelled, and says what it left', async () => {
    const { org } = orgOf({
      Contact: PEOPLE,
      CaseHistory: moved({ CaseId: 'case-1' }, 'Contact', [JANE, JOHN]),
    });
    const elsewhere = await PersonNamedElsewhere.read(org, [deleted()]);
    elsewhere.add('Contact', [JANE]);
    await elsewhere.delete({ stop: () => true });
    expect(org.destroy).not.toHaveBeenCalled();
    expect(elsewhere.result()).toMatchObject([{ deleted: 0, left: 2 }]);
  });
});

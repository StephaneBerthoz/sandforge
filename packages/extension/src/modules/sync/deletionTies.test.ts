import { describe, expect, it } from 'vitest';
import { syncNoteWords } from '@sandforge/shared';
import type { FieldInfo } from '../forge/ForgeExecutor.js';
import { fakeId } from '../../test/sampleSource.js';
import {
  DeletionsGone,
  foreseeNeverBack,
  foreseenWords,
  mayNotComeBackAloneWords,
  mayNotComeBackWords,
  neverBackOf,
  relationsAmong,
  relationsMadeAgainWords,
  sendingOrder,
  tiesOf,
  untied,
  type RecordTies,
} from './deletionTies.js';
import type { TargetWriteFields } from './targetWriteFields.js';

type Tying = Pick<TargetWriteFields, 'deletedWith' | 'heldBy' | 'fields' | 'undeletable'>;

/** The fields of a describe, a lookup by the objects it names. */
const fieldsOf = (fields: Readonly<Record<string, readonly string[]>>): FieldInfo[] =>
  Object.entries(fields).map(([name, referenceTo]) => ({
    name,
    queryable: true,
    createable: true,
    isReference: referenceTo.length > 0,
    ...(referenceTo.length > 0 ? { referenceTo: [...referenceTo] } : {}),
  }));

/** What the target describes of a few objects of a sales org. */
const DESCRIBES: Readonly<Record<string, Tying>> = {
  Account: {
    // An account lists what hangs from its person contact too.
    deletedWith: new Set([
      'Contact.AccountId',
      'Opportunity.AccountId',
      'Entitlement.AccountId',
      'Note__c.Contact__c',
    ]),
    heldBy: new Set(['Case.AccountId']),
    fields: fieldsOf({ Id: [], ParentId: ['Account'] }),
  },
  Contact: {
    deletedWith: new Set(['Note__c.Contact__c']),
    fields: fieldsOf({ Id: [], AccountId: ['Account'], ReportsToId: ['Contact'] }),
  },
  Note__c: { fields: fieldsOf({ Id: [], Contact__c: ['Contact'] }) },
  Case: { fields: fieldsOf({ Id: [], AccountId: ['Account'], ContactId: ['Contact'] }) },
  Entitlement: { fields: fieldsOf({ Id: [], AccountId: ['Account'] }) },
  Opportunity: {
    fields: fieldsOf({ Id: [], AccountId: ['Account'], Pricebook2Id: ['Pricebook2'], IsWon: [] }),
  },
  Pricebook2: { heldBy: new Set(['Opportunity.Pricebook2Id']), fields: fieldsOf({ Id: [] }) },
};

const describeOf = async (name: string): Promise<Tying> => {
  const described = DESCRIBES[name];
  if (!described) throw new Error(`${name} is not described`);
  return described;
};

const [A1, A2] = [fakeId('001', 1), fakeId('001', 2)];
const [C1, C2] = [fakeId('003', 1), fakeId('003', 2)];
const [O1, O2] = [fakeId('006', 1), fakeId('006', 2)];
const K1 = fakeId('500', 1);
const B1 = fakeId('01s', 1);

/** A target that answers a read of an object by its `rows`, and keeps the statements it was asked. */
function reading(rows: Readonly<Record<string, ReadonlyArray<Record<string, unknown>>>>) {
  const asked: string[] = [];
  const query = async (soql: string): Promise<readonly unknown[]> => {
    asked.push(soql);
    const name = /FROM (\w+)/.exec(soql)?.[1] ?? '';
    return (rows[name] ?? []).filter(({ Id }) => soql.includes(String(Id)));
  };
  return { asked, query };
}

/** A record with what it hangs from and what it keeps. */
const record = (
  objectApiName: string,
  id: string,
  ties: { goesWith?: readonly string[]; keeps?: readonly string[]; mayRefuse?: boolean } = {},
): RecordTies => ({
  id,
  objectApiName,
  goesWith: new Set((ties.goesWith ?? []).map((of) => of.slice(0, 15))),
  keeps: new Set((ties.keeps ?? []).map((of) => of.slice(0, 15))),
  mayRefuse: ties.mayRefuse ?? false,
});

const named = (
  relations: ReadonlyArray<{ child: string; field: string; parent: string; kind: string }>,
) =>
  relations.map(({ child, field, parent, kind }) => `${child}.${field} ${kind} ${parent}`).sort();

describe('relationsAmong', () => {
  it('tells what a delete takes along, what refuses it, and the lookups that do neither', async () => {
    const { relations } = await relationsAmong(['Contact', 'Case', 'Account'], describeOf);
    expect(named(relations)).toEqual([
      'Account.ParentId lookup Account',
      'Case.AccountId restricted Account',
      'Case.ContactId lookup Contact',
      'Contact.AccountId cascade Account',
      'Contact.ReportsToId lookup Contact',
    ]);
  });

  it('takes an entitlement as keeping its account, which the org refuses though it says otherwise', async () => {
    const { relations } = await relationsAmong(['Entitlement', 'Account'], describeOf);
    expect(named(relations)).toContain('Entitlement.AccountId restricted Account');
  });

  it('leaves out of an account the lookup of its person contact’s own records', async () => {
    const { relations } = await relationsAmong(['Note__c', 'Contact', 'Account'], describeOf);
    expect(named(relations).filter((of) => of.startsWith('Note__c'))).toEqual([
      'Note__c.Contact__c cascade Contact',
    ]);
  });

  it('ties nothing of an object the target does not describe', async () => {
    const { relations, named: fields } = await relationsAmong(['Lead', 'Contact'], describeOf);
    expect(named(relations)).toEqual(['Contact.ReportsToId lookup Contact']);
    expect([...fields.keys()]).toEqual(['Contact']);
  });
});

describe('sendingOrder', () => {
  const orderOf = async (...names: string[]): Promise<string[]> =>
    sendingOrder(names, (await relationsAmong(names, describeOf)).relations);

  it('sends a parent before what its delete takes along, and after what refuses it', async () => {
    expect(await orderOf('Note__c', 'Case', 'Contact', 'Account')).toEqual([
      'Case',
      'Account',
      'Contact',
      'Note__c',
    ]);
  });

  it('sends the opportunities before the price book they name, their account before both', async () => {
    expect(await orderOf('Pricebook2', 'Opportunity', 'Account')).toEqual([
      'Account',
      'Opportunity',
      'Pricebook2',
    ]);
  });

  it('keeps the order given where no lookup says', async () => {
    expect(await orderOf('Pricebook2', 'Contact')).toEqual(['Pricebook2', 'Contact']);
    expect(await orderOf('Contact', 'Pricebook2')).toEqual(['Contact', 'Pricebook2']);
  });
});

describe('tiesOf', () => {
  it('reads the lookups that tie a record, and whether an opportunity is closed won', async () => {
    const { asked, query } = reading({
      Opportunity: [
        { Id: O1, AccountId: A1, Pricebook2Id: B1, IsWon: true },
        { Id: O2, AccountId: null, Pricebook2Id: null, IsWon: false },
      ],
    });
    const among = await relationsAmong(['Opportunity', 'Pricebook2', 'Account'], describeOf);

    const { records, unread } = await tiesOf('Opportunity', [O1, O2], among, query);

    expect(asked).toEqual([
      `SELECT Id, Pricebook2Id, AccountId, IsWon FROM Opportunity WHERE Id IN ('${O1}', '${O2}')`,
    ]);
    expect(unread).toBeUndefined();
    expect(records).toEqual([
      record('Opportunity', O1, { goesWith: [A1], keeps: [B1], mayRefuse: true }),
      record('Opportunity', O2),
    ]);
  });

  it('asks nothing of an object no lookup ties to the others', async () => {
    const { asked, query } = reading({});
    const among = await relationsAmong(['Contact', 'Case'], describeOf);
    expect(await tiesOf('Case', [K1], among, query)).toEqual({ records: [untied('Case', K1)] });
    expect(asked).toEqual([]);
  });

  it('ties to none, and says why, the records the target would not read, those of another call read all the same', async () => {
    const ids = Array.from({ length: 201 }, (_, at) => fakeId('003', at + 1));
    const among = await relationsAmong(['Contact', 'Account'], describeOf);
    const { records, unread } = await tiesOf('Contact', ids, among, async (soql) => {
      if (soql.includes(ids[0])) throw new Error('QUERY_TIMEOUT');
      return [{ Id: ids[200], AccountId: A1 }];
    });
    expect(unread).toEqual({ ids: ids.slice(0, 200), why: 'QUERY_TIMEOUT' });
    expect(records).toHaveLength(201);
    expect(records[0]).toEqual(untied('Contact', ids[0]));
    expect(records[200]).toEqual(record('Contact', ids[200], { goesWith: [A1] }));
  });
});

describe('DeletionsGone', () => {
  it('loses the relation of a contact to another account once both are deleted', () => {
    const gone = new DeletionsGone();
    const [account, other] = [record('Account', A1), record('Account', A2)];
    const contact = record('Contact', C1, { goesWith: [A1] });
    const relation = record('AccountContactRelation', fakeId('07k', 1), { goesWith: [C1, A2] });
    for (const each of [account, other, contact, relation]) gone.tie(each);

    expect(gone.went(A1, [contact, relation])).toEqual([]);
    expect(gone.went(A2)).toEqual([relation]);
  });

  it('loses with a record what went along with it', () => {
    const gone = new DeletionsGone();
    const note = record('Note__c', fakeId('a00', 1), { goesWith: [C1] });
    const contact = record('Contact', C1, { goesWith: [A1] });
    for (const each of [note, contact, record('Account', A1)]) gone.tie(each);
    gone.went(C1, [note]);
    expect(gone.went(A1)).toEqual([contact, note]);
  });
});

describe('neverBackOf', () => {
  const lost = (records: RecordTies[], ...order: string[]): string[] =>
    neverBackOf(records, order).map(({ id }) => id);

  it('counts none of the records that go with the one they hang from', () => {
    const records = [record('Contact', C1, { goesWith: [A1] }), record('Account', A1)];
    expect(lost(records, 'Account', 'Contact')).toEqual([]);
  });

  it('counts an opportunity closed won under its account, and one gone with its account before its price book', () => {
    const records = [
      record('Opportunity', O1, { goesWith: [A1], mayRefuse: true }),
      record('Opportunity', O2, { goesWith: [A1], keeps: [B1] }),
      record('Account', A1),
      record('Pricebook2', B1),
    ];
    expect(lost(records, 'Account', 'Opportunity', 'Pricebook2')).toEqual([O1, O2]);
  });

  it('sends once more a record another kept, which goes after it, and counts that one', () => {
    const records = [
      record('Account', A1),
      record('Case', K1, { keeps: [A1] }),
      record('Contact', C1, { goesWith: [A1] }),
    ];
    expect(lost(records, 'Account', 'Contact', 'Case')).toEqual([K1]);
  });

  it('ends on records that hang from one another in a ring', () => {
    const records = [
      record('Contact', C1, { goesWith: [C2] }),
      record('Contact', C2, { goesWith: [C1] }),
    ];
    expect(lost(records, 'Contact')).toEqual([]);
  });
});

describe('mayNotComeBackWords', () => {
  it('are told by the panel in its own words', () => {
    expect(syncNoteWords(mayNotComeBackWords(3, 'Case'))).toEqual([
      { key: 'syncNotes.mayNotComeBack', params: { count: 3, object: 'Case' } },
    ]);
  });
});

describe('foreseenWords', () => {
  const describeAs = async (name: string): Promise<Tying> => ({
    ...(name === 'CampaignMember' ? { undeletable: false } : {}),
  });

  it('say what each object loses, and that the removal makes a relation of contacts again', async () => {
    expect(await foreseenWords(3, 'Case', describeAs)).toBe(mayNotComeBackWords(3, 'Case'));
    expect(await foreseenWords(2, 'AccountContactRelation', describeAs)).toBe(
      relationsMadeAgainWords(2),
    );
    expect(await foreseenWords(1, 'CampaignMember', describeAs)).toBe(
      mayNotComeBackAloneWords(1, 'CampaignMember'),
    );
    expect(await foreseenWords(1, 'Case', undefined)).toBe(mayNotComeBackWords(1, 'Case'));
  });

  it('are told by the panel in its own words', () => {
    expect(syncNoteWords(mayNotComeBackAloneWords(3, 'CampaignMember'))).toEqual([
      { key: 'syncNotes.mayNotComeBackAlone', params: { count: 3, object: 'CampaignMember' } },
    ]);
    expect(syncNoteWords(relationsMadeAgainWords(2))).toEqual([
      { key: 'syncNotes.relationsMadeAgain', params: { count: 2 } },
    ]);
  });
});

describe('foreseeNeverBack', () => {
  it('counts lost a record deleted on its own that the bin gives back only with another', async () => {
    const [M1, M2] = [fakeId('00v', 1), fakeId('00v', 2)];
    const { query } = reading({
      CampaignMember: [
        { Id: M1, ContactId: C1 },
        { Id: M2, ContactId: C2 },
      ],
    });
    const deletes = new Map([
      ['Contact', [C1]],
      ['CampaignMember', [M1, M2]],
    ]);
    const counts = await foreseeNeverBack({
      written: ['Contact', 'CampaignMember'],
      named: async (name) => deletes.get(name) ?? [],
      describe: async (name) =>
        name === 'Contact'
          ? { deletedWith: new Set(['CampaignMember.ContactId']) }
          : { undeletable: false, fields: fieldsOf({ Id: [], ContactId: ['Contact'] }) },
      query,
    });
    // The first goes, and comes back, with its contact.
    expect([...counts]).toEqual([['CampaignMember', 1]]);
  });

  describe('of accounts alone, one contact of which a person related to the other', () => {
    const R1 = fakeId('07k', 1);
    const RELATED: Tying = {
      deletedWith: new Set(['Contact.AccountId', 'AccountContactRelation.AccountId']),
    };
    const accountsAlone = async (describe: (name: string) => Promise<Tying>) => {
      const { query } = reading({
        Contact: [{ Id: C1, AccountId: A1 }],
        AccountContactRelation: [{ Id: R1, ContactId: C1, AccountId: A2 }],
      });
      const asked: string[] = [];
      const unread: string[] = [];
      const counts = await foreseeNeverBack({
        written: ['Account'],
        named: async (name) => {
          asked.push(name);
          return [A1, A2];
        },
        describe,
        // The statement names the accounts: the relation is found by the one it leads to.
        query: async (soql) =>
          soql.includes('FROM AccountContactRelation') && soql.includes(A2)
            ? [{ Id: R1, ContactId: C1, AccountId: A2 }]
            : query(soql),
        relationsUnread: (why) => unread.push(why),
      });
      return { counts: [...counts], asked, unread };
    };

    it('counts the relation, though the run deletes from no other object', async () => {
      expect(await accountsAlone(async () => RELATED)).toEqual({
        counts: [['AccountContactRelation', 1]],
        asked: ['Account'],
        unread: [],
      });
    });

    it('asks nothing in an org that relates a contact to its own account alone', async () => {
      const without = async () => ({ deletedWith: new Set(['Contact.AccountId']) });
      expect(await accountsAlone(without)).toEqual({ counts: [], asked: [], unread: [] });
    });

    it('says that the relations could not be read of accounts the target would not describe', async () => {
      const refused = async () => {
        throw new Error('timed out');
      };
      expect(await accountsAlone(refused)).toEqual({
        counts: [],
        asked: ['Account'],
        unread: ['timed out'],
      });
    });
  });

  it('counts the relations of more contacts of one account than a call takes arguments', async () => {
    const VOLUME = 200_000;
    const relations = Array.from({ length: VOLUME }, (_, n) => ({
      Id: fakeId('07k', n),
      ContactId: fakeId('003', n),
      AccountId: A2,
    }));

    const counts = await foreseeNeverBack({
      written: ['Account', 'Contact'],
      named: async (name) =>
        name === 'Account' ? [A2, A1] : relations.map(({ ContactId }) => ContactId),
      describe: async (name) =>
        name === 'Account'
          ? { deletedWith: new Set(['Contact.AccountId', 'AccountContactRelation.AccountId']) }
          : { fields: fieldsOf({ Id: [], AccountId: ['Account'] }) },
      query: async (soql) => {
        if (soql.includes(' AccountId IN (')) return soql.includes('IsDirect') ? relations : [];
        if (soql.includes('IsDirect')) return [];
        return [...soql.matchAll(/'(\w+)'/g)].map(([, Id]) => ({ Id, AccountId: A1 }));
      },
    });

    // The first account takes them, the second their contacts: none comes back.
    expect([...counts]).toEqual([['AccountContactRelation', VOLUME]]);
  }, 60_000);

  it('says why the relations of contacts to other accounts could not be read', async () => {
    const unread: string[] = [];
    const counts = await foreseeNeverBack({
      written: ['Account', 'Contact'],
      named: async (name) => (name === 'Account' ? [A1] : [C1]),
      describe: async (name) =>
        name === 'Account'
          ? { deletedWith: new Set(['Contact.AccountId', 'AccountContactRelation.AccountId']) }
          : { fields: fieldsOf({ Id: [], AccountId: ['Account'] }) },
      query: async (soql) => {
        if (soql.includes('FROM AccountContactRelation')) throw new Error('timed out');
        return [{ Id: C1, AccountId: A1 }];
      },
      relationsUnread: (why) => unread.push(why),
    });
    expect([...counts]).toEqual([]);
    expect(unread).toEqual(['timed out']);
  });

  it('counts per object, of what a run would delete, what its removal would not bring back', async () => {
    const { query } = reading({
      Case: [{ Id: K1, AccountId: A1 }],
      Contact: [
        { Id: C1, AccountId: A1 },
        { Id: C2, AccountId: A2 },
      ],
    });
    const deletes = new Map([
      ['Account', [A1]],
      ['Contact', [C1, C2]],
      ['Case', [K1]],
    ]);
    const counts = await foreseeNeverBack({
      written: ['Lead', 'Account', 'Contact', 'Case'],
      named: async (name) => deletes.get(name) ?? [],
      describe: describeOf,
      query,
    });
    expect([...counts]).toEqual([['Case', 1]]);
  });

  it('asks nothing when no lookup ties the objects deleted from', async () => {
    const { asked, query } = reading({});
    const counts = await foreseeNeverBack({
      written: ['Contact'],
      named: async (name) => {
        asked.push(name);
        return [C1];
      },
      describe: describeOf,
      query,
    });
    expect(counts.size).toBe(0);
    expect(asked).toEqual([]);
  });
});

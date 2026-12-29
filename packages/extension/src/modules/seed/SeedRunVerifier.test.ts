import { describe, expect, it } from 'vitest';
import type { SyncRunKept } from '../sync/SyncRunCreations.js';
import type { VerifiedOrg } from '../forge/RunVerifier.js';
import {
  SeedRunVerifier,
  declaredMembership,
  seedRunLeft,
  seedVerificationTotals,
} from './SeedRunVerifier.js';

/** A fake id: the object's prefix, then a counter. */
const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const RUN_USER = id('005', 1);
const STARTED = '2026-10-01T09:59:00.000Z';
const ENDED = '2026-10-01T10:00:00.000Z';
const DURING = '2026-10-01T09:59:30.000+0000';
const BEFORE = '2026-09-01T08:00:00.000+0000';

type Row = Record<string, unknown>;
type Field = { name: string; type: string; createable?: boolean; referenceTo?: string[] };

/** A row of the run, created by its user during it and not modified since. */
const ofTheRun = (rowId: string, fields: Row = {}): Row => ({
  Id: rowId,
  CreatedById: RUN_USER,
  CreatedDate: DURING,
  LastModifiedDate: DURING,
  LastModifiedById: RUN_USER,
  ...fields,
});

const ACCOUNT: Field[] = [
  { name: 'Id', type: 'id' },
  { name: 'Name', type: 'string', createable: true },
  { name: 'Phone', type: 'phone', createable: true },
  { name: 'CreatedById', type: 'reference' },
];
const CONTACT: Field[] = [
  { name: 'Id', type: 'id' },
  { name: 'LastName', type: 'string', createable: true },
  { name: 'Email', type: 'email', createable: true },
  { name: 'AccountId', type: 'reference', createable: true, referenceTo: ['Account'] },
  { name: 'CreatedById', type: 'reference' },
];

/**
 * An org answering the reads of a verification: by id, those it archived
 * (`IsArchived`) to `queryAll` alone, the recycle bin, a
 * count of what a user created between two dates, the contact roles of
 * opportunities, the direct relations of contacts, and the links of cases to articles.
 */
function fakeOrg(tables: Record<string, { fields: Field[]; rows: Row[] }>): VerifiedOrg {
  const rowsOf = (object: string): Row[] => tables[object]?.rows ?? [];
  const answer = (statement: string, all: boolean) => {
    const soql = statement.replace(/ AND IsDeleted = false$/, '');
    const count =
      /^SELECT COUNT\(\) FROM (\w+) WHERE CreatedById = '(\w+)' AND CreatedDate >= (\S+) AND CreatedDate <= (\S+)$/.exec(
        soql,
      );
    if (count) {
      const [, object, user, from, to] = count;
      const n = rowsOf(object).filter(
        (row) =>
          (all || row.IsArchived !== true) &&
          row.CreatedById === user &&
          Date.parse(String(row.CreatedDate)) >= Date.parse(from) &&
          Date.parse(String(row.CreatedDate)) <= Date.parse(to),
      ).length;
      return { totalSize: n, records: [] };
    }
    const roles = /FROM OpportunityContactRole WHERE OpportunityId IN \((.*)\) ORDER BY/.exec(soql);
    if (roles) {
      const asked = roles[1].split(', ').map((quoted) => quoted.slice(1, -1));
      const records = rowsOf('OpportunityContactRole')
        .filter((row) => asked.includes(String(row.OpportunityId)))
        .map((row) => {
          const opportunity = rowsOf('Opportunity').find((o) => o.Id === row.OpportunityId) ?? {};
          return {
            ...row,
            Opportunity: {
              CreatedDate: opportunity.CreatedDate,
              CreatedById: opportunity.CreatedById,
            },
          };
        });
      return { totalSize: records.length, records };
    }
    const links = /^SELECT Id FROM CaseArticle WHERE CaseId IN \((.*)\)$/.exec(soql);
    if (links) {
      const asked = links[1].split(', ').map((quoted) => quoted.slice(1, -1));
      const records = rowsOf('CaseArticle').filter((row) => asked.includes(String(row.CaseId)));
      return { totalSize: records.length, records };
    }
    const direct =
      /FROM AccountContactRelation WHERE IsDirect = true AND ContactId IN \((.*)\)$/.exec(soql);
    if (direct) {
      const asked = direct[1].split(', ').map((quoted) => quoted.slice(1, -1));
      const records = rowsOf('AccountContactRelation').filter(
        (row) => row.IsDirect === true && asked.includes(String(row.ContactId)),
      );
      return { totalSize: records.length, records };
    }
    const byId = /^SELECT (.+) FROM (\w+) WHERE Id IN \((.*)\)$/.exec(soql);
    if (!byId) throw new Error(`unexpected query: ${soql}`);
    const [, cols, object, list] = byId;
    if (!tables[object]) throw new Error(`INVALID_TYPE: ${object}`);
    const ids = list.split(', ').map((quoted) => quoted.slice(1, -1));
    const records = rowsOf(object)
      .filter((row) => ids.includes(String(row.Id)) && (all || row.IsArchived !== true))
      .map((row) =>
        Object.fromEntries(
          cols.split(', ').map((c) => [c, c === 'IsDeleted' ? false : (row[c] ?? null)]),
        ),
      );
    return { totalSize: records.length, records };
  };
  return {
    query: async (soql) => answer(soql, false),
    queryAll: async (soql) => answer(soql, true),
    describe: async (name) => {
      const table = tables[name];
      if (!table) throw new Error(`INVALID_TYPE: ${name}`);
      return { name, label: name, fields: table.fields.map((f) => ({ label: f.name, ...f })) };
    },
    describeGlobal: async () => ({
      sobjects: Object.keys(tables).map((name) => ({
        name,
        keyPrefix: String(rowsOf(name)[0]?.Id ?? '').slice(0, 3) || null,
      })),
    }),
  };
}

/** A seed of two accounts and two contacts under them, its contacts' AccountId declared. */
function seed(over: Partial<SyncRunKept> = {}): SyncRunKept {
  return {
    runId: 'sandforge-seed-1',
    configId: 'sandforge-seed',
    configName: 'sandforge-seed',
    sourceOrgId: 'DEV',
    targetOrgId: 'DEV',
    startedAt: STARTED,
    firstWrittenAt: STARTED,
    lastWriteAt: ENDED,
    end: { at: ENDED, status: 'success' },
    created: [
      { objectApiName: 'Account', ids: [id('001', 1), id('001', 2)] },
      { objectApiName: 'Contact', ids: [id('003', 1), id('003', 2)] },
    ],
    runUserId: RUN_USER,
    links: [
      { objectApiName: 'Contact', field: 'AccountId', parentObject: 'Account', parents: 'run' },
    ],
    ...over,
  };
}

/** The target of {@link seed}, each record as the run wrote it but what `over` changed since. */
function targetOf(over: Row[] = []): Record<string, { fields: Field[]; rows: Row[] }> {
  const changed = (row: Row): Row => ({ ...row, ...(over.find((o) => o.Id === row.Id) ?? {}) });
  return {
    Account: {
      fields: ACCOUNT,
      rows: [
        ofTheRun(id('001', 1), { Phone: '+33 6 39 98 00 01' }),
        ofTheRun(id('001', 2), { Phone: '+33 6 39 98 00 02' }),
        // The org's own, from before the run.
        { Id: id('001', 8), CreatedById: id('005', 2), CreatedDate: BEFORE },
      ],
    },
    Contact: {
      fields: CONTACT,
      rows: [
        ofTheRun(id('003', 1), { AccountId: id('001', 1), Email: 'ada@example.com' }),
        ofTheRun(id('003', 2), { AccountId: id('001', 2), Email: 'bo@test.example' }),
      ].map(changed),
    },
  };
}

const NO_WAIT = { sleep: async () => undefined, now: () => new Date('2026-10-01T11:00:00.000Z') };

describe('SeedRunVerifier', () => {
  it('verifies a seed whose records are there, whose lookups point at its own parents, and whose contact points reach nobody', async () => {
    const verification = await new SeedRunVerifier({ target: fakeOrg(targetOf()) }).verify(
      { run: seed() },
      NO_WAIT,
    );

    expect(verification.verdict).toBe('verified');
    expect(verification.recordsVerdict).toBe('verified');
    expect(verification.linksBy).toBe('declared');
    expect(verification.linksUnchecked).toBeUndefined();
    expect(verification.objects.find((o) => o.objectApiName === 'Contact')).toMatchObject({
      expected: 2,
      present: 2,
      linksChecked: 2,
      linksBroken: 0,
    });
    expect(verification.contactPoints).toEqual({ records: 4, reachable: 0, fields: [] });
    expect(verification.knowledge).toBeUndefined();
  });

  it('takes no record for changed since a run whose machine stood five minutes behind the org then, and is right now', async () => {
    const behind = (at: string): string => new Date(Date.parse(at) - 5 * 60_000).toISOString();
    const file: Partial<SyncRunKept> = {
      startedAt: behind(STARTED),
      firstWrittenAt: behind(STARTED),
      lastWriteAt: behind(ENDED),
      end: { at: behind(ENDED), status: 'success' },
      clock: [{ at: behind(STARTED), ahead: 5 * 60_000 }],
    };

    const verification = await new SeedRunVerifier({ target: fakeOrg(targetOf()) }).verify(
      { run: seed(file) },
      NO_WAIT,
    );

    expect(verification.verdict).toBe('verified');
    expect(verification.objects.map((object) => object.changed)).toEqual([0, 0]);
  });

  it('names a lookup the target rewrote outside the run, and is partial', async () => {
    const verification = await new SeedRunVerifier({
      target: fakeOrg(targetOf([{ Id: id('003', 2), AccountId: id('001', 8) }])),
    }).verify({ run: seed() }, NO_WAIT);

    expect(verification.verdict).toBe('partial');
    const contacts = verification.objects.find((o) => o.objectApiName === 'Contact');
    expect(contacts?.brokenLinks).toEqual([
      {
        recordId: id('003', 2),
        field: 'AccountId',
        expected: 'Account',
        found: id('001', 8),
        parents: 'run',
      },
    ]);
  });

  it('sees a lookup the target rewrote on the last of 500 contacts, past the first twenty', async () => {
    // A seed writes an object in calls of two hundred: the last call's
    // records were never among the first twenty the check used to read.
    const contacts = Array.from({ length: 500 }, (_, i) => id('003', i + 1));
    const target = targetOf();
    target.Contact.rows = contacts.map((contact, i) =>
      ofTheRun(contact, { AccountId: i === 499 ? id('001', 8) : id('001', 1) }),
    );

    const verification = await new SeedRunVerifier({ target: fakeOrg(target) }).verify(
      {
        run: seed({
          created: [
            { objectApiName: 'Account', ids: [id('001', 1), id('001', 2)] },
            { objectApiName: 'Contact', ids: contacts },
          ],
        }),
      },
      NO_WAIT,
    );

    expect(verification.verdict).toBe('partial');
    const contact = verification.objects.find((o) => o.objectApiName === 'Contact');
    expect(contact).toMatchObject({ expected: 500, present: 500, linksChecked: 20 });
    expect(contact?.brokenLinks).toEqual([
      {
        recordId: id('003', 500),
        field: 'AccountId',
        expected: 'Account',
        found: id('001', 8),
        parents: 'run',
      },
    ]);
  });

  it('counts an address someone can be reached at, field by field, and lowers the verdict the records alone reached', async () => {
    const verification = await new SeedRunVerifier({
      target: fakeOrg(targetOf([{ Id: id('003', 2), Email: 'someone@company.fr' }])),
    }).verify({ run: seed() }, NO_WAIT);

    expect(verification.recordsVerdict).toBe('verified');
    expect(verification.verdict).toBe('partial');
    expect(verification.contactPoints).toMatchObject({
      reachable: 1,
      fields: [{ objectApiName: 'Contact', field: 'Email', values: 1 }],
    });
    // A count and a field name: never the address.
    expect(JSON.stringify(verification)).not.toContain('someone@company.fr');
  });

  it('counts a phone number someone can be reached at in a task the org has archived', async () => {
    const target = {
      Task: {
        fields: [
          { name: 'Id', type: 'id' },
          { name: 'Direct_Line__c', type: 'phone', createable: true },
        ],
        rows: [
          ofTheRun(id('00T', 1), { Direct_Line__c: '+33 6 12 34 56 78', IsArchived: true }),
          ofTheRun(id('00T', 2), { Direct_Line__c: '+33 6 39 98 00 01' }),
        ],
      },
    };

    const verification = await new SeedRunVerifier({ target: fakeOrg(target) }).verify(
      {
        run: seed({
          created: [{ objectApiName: 'Task', ids: [id('00T', 1), id('00T', 2)] }],
          links: [],
        }),
      },
      NO_WAIT,
    );

    expect(verification.recordsVerdict).toBe('verified');
    expect(verification.verdict).toBe('partial');
    expect(verification.contactPoints).toMatchObject({
      records: 2,
      reachable: 1,
      fields: [{ objectApiName: 'Task', field: 'Direct_Line__c', values: 1 }],
    });
  });

  it('expects the addresses an import kept as read', async () => {
    const verification = await new SeedRunVerifier({
      target: fakeOrg(targetOf([{ Id: id('003', 2), Email: 'someone@company.fr' }])),
    }).verify({ run: seed({ origin: 'csv', keepContactPoints: true }) }, NO_WAIT);

    expect(verification.verdict).toBe('verified');
    expect(verification.contactPoints).toMatchObject({ kept: true, reachable: 1 });
  });

  it('reads the lookups of a run kept before runs declared them from the describe, an empty one uncounted', async () => {
    const run = seed();
    delete run.links;
    const verification = await new SeedRunVerifier({
      target: fakeOrg(targetOf([{ Id: id('003', 2), AccountId: null }])),
    }).verify({ run }, NO_WAIT);

    expect(verification.linksBy).toBe('described');
    expect(verification.verdict).toBe('verified');
    expect(verification.objects.find((o) => o.objectApiName === 'Contact')).toMatchObject({
      linksChecked: 1,
      linksBroken: 0,
    });
  });

  it('counts the contact role the platform wrote with an opportunity of the run with the run’s, never past it', async () => {
    const run = seed({
      created: [
        { objectApiName: 'Opportunity', ids: [id('006', 1)] },
        { objectApiName: 'OpportunityContactRole', ids: [id('00K', 1)] },
      ],
      links: [],
    });
    const target = fakeOrg({
      Opportunity: {
        fields: [{ name: 'Id', type: 'id' }],
        rows: [ofTheRun(id('006', 1))],
      },
      OpportunityContactRole: {
        fields: [{ name: 'Id', type: 'id' }],
        rows: [
          // The platform's, made with the opportunity, and the run's own.
          ofTheRun(id('00K', 2), { OpportunityId: id('006', 1), ContactId: id('003', 1) }),
          ofTheRun(id('00K', 1), { OpportunityId: id('006', 1), ContactId: id('003', 2) }),
        ],
      },
    });

    const verification = await new SeedRunVerifier({ target }).verify({ run }, NO_WAIT);

    const roles = verification.objects.find((o) => o.objectApiName === 'OpportunityContactRole');
    expect(roles).toMatchObject({ expected: 1, present: 1, withTheirRecord: 1 });
    expect(roles?.moreInTheWindow).toBeUndefined();
    expect(verification.verdict).toBe('verified');
  });

  it('counts the relation the platform made of a contact of the run with its account with the run’s', async () => {
    const run = seed({
      created: [
        { objectApiName: 'Contact', ids: [id('003', 1)] },
        { objectApiName: 'AccountContactRelation', ids: [id('07k', 1)] },
      ],
      links: [],
    });
    const target = fakeOrg({
      Contact: { fields: [{ name: 'Id', type: 'id' }], rows: [ofTheRun(id('003', 1))] },
      AccountContactRelation: {
        fields: [{ name: 'Id', type: 'id' }],
        rows: [
          ofTheRun(id('07k', 2), { ContactId: id('003', 1), IsDirect: true }),
          ofTheRun(id('07k', 1), { ContactId: id('003', 1), IsDirect: false }),
        ],
      },
    });

    const verification = await new SeedRunVerifier({ target }).verify({ run }, NO_WAIT);

    const relations = verification.objects.find(
      (o) => o.objectApiName === 'AccountContactRelation',
    );
    expect(relations).toMatchObject({ expected: 1, present: 1, withTheirRecord: 1 });
    expect(relations?.moreInTheWindow).toBeUndefined();
    expect(verification.verdict).toBe('verified');
  });

  it('reads the articles online and the cases linked against what the run said, and is partial short of it', async () => {
    const run = seed({
      created: [
        { objectApiName: 'Case', ids: [id('500', 1), id('500', 2)] },
        { objectApiName: 'Knowledge__kav', ids: [id('ka0', 1), id('ka0', 2)] },
      ],
      links: [],
    });
    const target = fakeOrg({
      Case: {
        fields: [{ name: 'Id', type: 'id' }],
        rows: [ofTheRun(id('500', 1)), ofTheRun(id('500', 2))],
      },
      Knowledge__kav: {
        fields: [{ name: 'Id', type: 'id' }],
        rows: [
          ofTheRun(id('ka0', 1), { PublishStatus: 'Online' }),
          ofTheRun(id('ka0', 2), { PublishStatus: 'Draft' }),
        ],
      },
      CaseArticle: { fields: [], rows: [{ Id: id('6Ef', 1), CaseId: id('500', 1) }] },
    });

    const verification = await new SeedRunVerifier({ target }).verify(
      {
        run,
        knowledge: {
          publish: { asked: 2, done: 2, notDone: [] },
          links: { asked: 1, done: 1, notDone: [] },
        },
      },
      NO_WAIT,
    );

    expect(verification.knowledge).toEqual({
      articles: 2,
      published: 1,
      publishedSaid: 2,
      linked: 1,
      linkedSaid: 1,
    });
    expect(verification.recordsVerdict).toBe('verified');
    expect(verification.verdict).toBe('partial');
    expect(seedVerificationTotals(verification)).toMatchObject({
      articlesPublished: 1,
      casesLinked: 1,
      reachableContactPoints: 0,
    });
  });
});

describe('declaredMembership', () => {
  it('checks a lookup of the run among its parents, holds an empty one when it wrote none, and names the parents given by id', () => {
    const links = declaredMembership({
      created: [{ objectApiName: 'Account', ids: [id('001', 1)] }],
      links: [
        { objectApiName: 'Contact', field: 'AccountId', parentObject: 'Account', parents: 'run' },
        { objectApiName: 'Case', field: 'AssetId', parentObject: 'Asset', parents: 'run' },
        { objectApiName: 'Case', field: 'AccountId', parentObject: 'Account', parents: 'org' },
        {
          objectApiName: 'Task',
          field: 'WhatId',
          parentObject: 'Account',
          parents: 'ids',
          ids: [id('001', 7)],
        },
      ],
    });

    expect(links).toEqual([
      expect.objectContaining({ field: 'AccountId', among: [id('001', 1)] }),
      expect.objectContaining({ field: 'AssetId', among: [], emptyHolds: true }),
      expect.objectContaining({ parents: 'org', among: [id('001', 1)], heldBefore: true }),
      expect.objectContaining({ parents: 'ids', among: [id('001', 7)] }),
    ]);
    expect(links[0].emptyHolds).toBeUndefined();
  });
});

describe('seedRunLeft', () => {
  it('says a run whose every record a removal took has nothing left to verify', () => {
    const run = seed();
    expect(seedRunLeft(run)).toBe(true);
    expect(
      seedRunLeft({
        ...run,
        removal: {
          undo: { removedAt: ENDED, deleted: 4, alreadyGone: 0, kept: 0, refused: 0 },
        },
      }),
    ).toBe(false);
  });
});

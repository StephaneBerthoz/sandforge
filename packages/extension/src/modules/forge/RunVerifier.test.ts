import { describe, expect, it, vi } from 'vitest';
import type { ForgeRunVerification, ForgeVerificationObject } from '@sandforge/shared';
import { lookup, readBackOrg } from '../../test/readBackOrg.js';
import {
  lookupsLeftEmptyByTheRun,
  refusedOtherThanByFilter,
  rowsCreated,
  RunVerifier,
  verificationTotals,
  writtenWithoutByObject,
  type LeftEmptyCount,
  type RunToVerify,
  type RunVerifyOptions,
  type SourceOrg,
  type VerifiedOrg,
} from './RunVerifier.js';

/** A fake target id: the object's prefix, then a counter. */
const tid = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
/** A fake source id, of the same shape. */
const sid = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}SRC`;

/** The target's date of the run's last stamp. */
const RUN_END = '2026-10-01T10:00:00.000Z';
const BEFORE_END = '2026-10-01T09:59:58.000+0000';
const AFTER_END = '2026-10-01T10:05:00.000+0000';
const RUN_USER = '005000000000001AAA';
const OTHER_USER = '005000000000002AAA';

/** One object of a fake org: its fields, its rows, and what is no longer there. */
interface FakeTable {
  fields: Array<{
    name: string;
    type: string;
    createable?: boolean;
    updateable?: boolean;
    referenceTo?: string[];
  }>;
  rows: Map<string, Record<string, unknown>>;
  /** Ids in the recycle bin. */
  deleted?: Set<string>;
  /** Columns the org refuses to read on this object. */
  refused?: string[];
  /** Whether a `queryAll` of it is refused. */
  binRefused?: boolean;
  /** The first three characters of its ids, as `describeGlobal` lists them. */
  keyPrefix?: string;
}

/** What a fake org was asked. */
interface Asked {
  queries: string[];
  queryAlls: string[];
}

/** How a read of tasks or events through the recycle bin ends: the live rows alone. */
const LIVE_ALONE = / AND IsDeleted = false$/;

/**
 * An org answering the queries a verification sends — `SELECT cols FROM obj
 * WHERE Id IN (…)` — from its tables, a row with the columns asked; those it
 * archived (`IsArchived`) to `queryAll` alone.
 */
function fakeOrg(tables: Record<string, FakeTable>): VerifiedOrg & SourceOrg & { asked: Asked } {
  const asked: Asked = { queries: [], queryAlls: [] };
  const answer = (statement: string, all: boolean) => {
    const soql = statement.replace(LIVE_ALONE, '');
    const match = /^SELECT (.+) FROM (\w+) WHERE Id IN \((.*)\)$/.exec(soql);
    if (!match) throw new Error(`unexpected query: ${soql}`);
    const [, cols, object, list] = match;
    const table = tables[object];
    if (!table) throw new Error(`INVALID_TYPE: sObject type '${object}' is not supported.`);
    if (all && table.binRefused) throw new Error('INVALID_FIELD: No such column IsDeleted');
    const columns = cols.split(', ');
    const refused = columns.find((c) => table.refused?.includes(c));
    if (refused) throw new Error(`INVALID_FIELD: No such column '${refused}'`);
    const ids = list.split(', ').map((quoted) => quoted.slice(1, -1));
    const records = ids.flatMap((id) => {
      const inBin = table.deleted?.has(id) === true;
      const row = table.rows.get(id);
      if (!row || (inBin && (!all || soql !== statement))) return [];
      if (row.IsArchived === true && !all) return [];
      const picked: Record<string, unknown> = { attributes: { type: object } };
      for (const c of columns) picked[c] = c === 'IsDeleted' ? inBin : (row[c] ?? null);
      return [picked];
    });
    return { totalSize: records.length, records };
  };
  return {
    asked,
    query: vi.fn(async (soql: string) => {
      asked.queries.push(soql);
      return answer(soql, false);
    }),
    queryAll: vi.fn(async (soql: string) => {
      asked.queryAlls.push(soql);
      return answer(soql, true);
    }),
    describe: vi.fn(async (name: string) => {
      const table = tables[name];
      if (!table) throw new Error(`INVALID_TYPE: ${name}`);
      return {
        name,
        label: name,
        fields: table.fields.map((f) => ({ label: f.name, ...f })),
      };
    }),
    describeGlobal: vi.fn(async () => ({
      sobjects: Object.entries(tables).map(([name, table]) => ({
        name,
        label: name,
        keyPrefix: table.keyPrefix ?? null,
      })),
    })),
  };
}

const ACCOUNT_FIELDS = [
  { name: 'Id', type: 'id' },
  { name: 'Name', type: 'string', createable: true, updateable: true },
  { name: 'ParentId', type: 'reference', createable: true, updateable: true },
  { name: 'OwnerId', type: 'reference', createable: true, updateable: true },
];
const CONTACT_FIELDS = [
  { name: 'Id', type: 'id' },
  { name: 'LastName', type: 'string', createable: true, updateable: true },
  { name: 'AccountId', type: 'reference', createable: true, updateable: true },
  { name: 'ReportsToId', type: 'reference', createable: true, updateable: true },
  { name: 'MasterRecordId', type: 'reference' },
];

/** A row of the target, last modified before the run ended. */
function targetRow(id: string, fields: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    Id: id,
    LastModifiedDate: BEFORE_END,
    LastModifiedById: RUN_USER,
    SystemModstamp: BEFORE_END,
    ...fields,
  };
}

/**
 * A run that created an account and two contacts under it, linked to an
 * account the target already held as the account's parent.
 */
function scenario() {
  const target = fakeOrg({
    Account: {
      fields: ACCOUNT_FIELDS,
      rows: new Map([[tid('001', 1), targetRow(tid('001', 1), { ParentId: tid('001', 9) })]]),
    },
    Contact: {
      fields: CONTACT_FIELDS,
      rows: new Map([
        [tid('003', 1), targetRow(tid('003', 1), { AccountId: tid('001', 1) })],
        [
          tid('003', 2),
          targetRow(tid('003', 2), { AccountId: tid('001', 1), ReportsToId: tid('003', 1) }),
        ],
      ]),
    },
  });
  const source = fakeOrg({
    Account: {
      fields: ACCOUNT_FIELDS,
      rows: new Map([
        [sid('001', 1), { Id: sid('001', 1), ParentId: sid('001', 9), OwnerId: RUN_USER }],
      ]),
    },
    Contact: {
      fields: CONTACT_FIELDS,
      rows: new Map([
        [sid('003', 1), { Id: sid('003', 1), AccountId: sid('001', 1) }],
        [
          sid('003', 2),
          { Id: sid('003', 2), AccountId: sid('001', 1), ReportsToId: sid('003', 1) },
        ],
      ]),
    },
  });
  const run: RunToVerify = {
    records: [
      { objectApiName: 'Contact', ids: [tid('003', 2), tid('003', 1)] },
      { objectApiName: 'Account', ids: [tid('001', 1)] },
    ],
    remapTable: {
      [sid('001', 1)]: tid('001', 1),
      [sid('001', 9)]: tid('001', 9),
      [sid('003', 1)]: tid('003', 1),
      [sid('003', 2)]: tid('003', 2),
    },
    runEndedAt: new Date(RUN_END),
  };
  return { target, source, run };
}

const NO_WAIT = { sleep: async () => undefined, now: () => new Date('2026-10-01T11:00:00.000Z') };

function objectOf(verification: ForgeRunVerification, name: string) {
  const object = verification.objects.find((o) => o.objectApiName === name);
  if (!object) throw new Error(`no ${name} in the verification`);
  return object;
}

/** A target holding the two contacts of {@link scenario}, pointing where given. */
function contactsPointing(
  accounts: readonly (string | null)[],
  reportsTo: readonly (string | null)[],
): VerifiedOrg & SourceOrg {
  return fakeOrg({
    Contact: {
      fields: CONTACT_FIELDS,
      rows: new Map(
        accounts.map((AccountId, i) => [
          tid('003', i + 1),
          targetRow(tid('003', i + 1), { AccountId, ReportsToId: reportsTo[i] }),
        ]),
      ),
    },
  });
}

describe('RunVerifier', () => {
  it('verifies a run whose records are all there and whose lookups point at the ids its parents got', async () => {
    const { target, source, run } = scenario();
    const verification = await new RunVerifier({ target, source }).verify(run, NO_WAIT);

    expect(verification.verdict).toBe('verified');
    expect(verification.attempts).toBe(2);
    expect(verification.verifiedAt).toBe('2026-10-01T11:00:00.000Z');
    expect(verification.linksUnchecked).toBeUndefined();
    expect(objectOf(verification, 'Contact')).toMatchObject({
      expected: 2,
      present: 2,
      deleted: 0,
      notVisible: 0,
      changed: 0,
      linksChecked: 3,
      linksBroken: 0,
    });
    // The account's parent, a record the target already held, is one the run
    // mapped: its lookup is checked too; its owner, a user, was never mapped.
    expect(objectOf(verification, 'Account')).toMatchObject({ linksChecked: 1, linksBroken: 0 });
  });

  it('tells a record in the recycle bin from one out of sight, and never takes the second for deleted', async () => {
    const { target, source, run } = scenario();
    const contacts = run.records[0];
    const gone = tid('003', 3);
    const binned = tid('003', 4);
    const table = {
      fields: CONTACT_FIELDS,
      rows: new Map([
        [tid('003', 1), targetRow(tid('003', 1), { AccountId: tid('001', 1) })],
        [binned, targetRow(binned)],
      ]),
      deleted: new Set([binned]),
    };
    const withBin = fakeOrg({
      Account: {
        fields: ACCOUNT_FIELDS,
        rows: new Map([[tid('001', 1), targetRow(tid('001', 1))]]),
      },
      Contact: table,
    });
    const verification = await new RunVerifier({ target: withBin, source }).verify(
      { ...run, records: [{ ...contacts, ids: [tid('003', 1), gone, binned] }] },
      NO_WAIT,
    );

    expect(verification.verdict).toBe('partial');
    expect(objectOf(verification, 'Contact')).toMatchObject({
      expected: 3,
      present: 1,
      deleted: 1,
      deletedIds: [binned],
      notVisible: 1,
      notVisibleIds: [gone],
    });
    // Once a reading, for the records it did not read back alone.
    const lookedFor = `SELECT Id, IsDeleted FROM Contact WHERE Id IN ('${gone}', '${binned}')`;
    expect(withBin.asked.queryAlls).toEqual([lookedFor, lookedFor]);
    expect(target.asked.queryAlls).toEqual([]);
  });

  it('says how many of the roots of a clone from records the target holds, one linked to among them', async () => {
    const { target, source, run } = scenario();
    const gone = tid('003', 3);
    const verification = await new RunVerifier({ target, source }).verify(
      {
        ...run,
        records: [
          { objectApiName: 'Contact', ids: [tid('003', 2), tid('003', 1), gone] },
          { objectApiName: 'Account', ids: [tid('001', 1)] },
        ],
        remapTable: { ...run.remapTable, [sid('003', 3)]: gone },
        roots: {
          objectApiName: 'Contact',
          sourceIds: [sid('003', 1), sid('003', 2), sid('003', 3), sid('003', 8)],
        },
      },
      NO_WAIT,
    );
    // The fourth root was never written: it is none of the three.
    expect(verification.roots).toEqual({ inTarget: 2, of: 3 });

    const { run: plain } = scenario();
    const linked = await new RunVerifier({ target, source }).verify(
      { ...plain, roots: { objectApiName: 'Account', sourceIds: [sid('001', 1), sid('001', 9)] } },
      NO_WAIT,
    );
    expect(linked.roots).toEqual({ inTarget: 2, of: 2 });
    expect(
      (await new RunVerifier({ target, source }).verify(plain, NO_WAIT)).roots,
    ).toBeUndefined();
  });

  it('counts the records it could not look for in the recycle bin as out of sight, and says why', async () => {
    const { source, run } = scenario();
    const org = fakeOrg({
      Contact: { fields: CONTACT_FIELDS, rows: new Map(), binRefused: true },
    });
    const verification = await new RunVerifier({ target: org, source }).verify(
      { ...run, records: [run.records[0]] },
      NO_WAIT,
    );

    expect(objectOf(verification, 'Contact')).toMatchObject({
      present: 0,
      deleted: 0,
      notVisible: 2,
      recycleBinUnread: 'INVALID_FIELD: No such column IsDeleted',
    });
  });

  it('reads the records back two hundred ids a query', async () => {
    const ids = Array.from({ length: 450 }, (_, i) => tid('001', i + 1));
    const org = fakeOrg({
      Account: { fields: ACCOUNT_FIELDS, rows: new Map(ids.map((id) => [id, targetRow(id)])) },
    });
    const verification = await new RunVerifier({
      target: org,
      source: { unavailable: 'not kept' },
    }).verify(
      {
        records: [{ objectApiName: 'Account', ids }],
        remapTable: {},
        runEndedAt: new Date(RUN_END),
      },
      NO_WAIT,
    );

    expect(objectOf(verification, 'Account').present).toBe(450);
    const firstReading = org.asked.queries.slice(0, 3);
    expect(firstReading.map((q) => q.split("', '").length)).toEqual([200, 200, 50]);
    expect(org.asked.queries).toHaveLength(6);
  });

  it('names a lookup that points elsewhere than the run set it, and one left empty', async () => {
    const { source, run } = scenario();
    const moved = fakeOrg({
      Account: {
        fields: ACCOUNT_FIELDS,
        rows: new Map([[tid('001', 1), targetRow(tid('001', 1), { ParentId: tid('001', 9) })]]),
      },
      Contact: {
        fields: CONTACT_FIELDS,
        rows: new Map([
          [tid('003', 1), targetRow(tid('003', 1), { AccountId: tid('001', 7) })],
          [tid('003', 2), targetRow(tid('003', 2), { AccountId: tid('001', 1) })],
        ]),
      },
    });
    const verification = await new RunVerifier({ target: moved, source }).verify(run, NO_WAIT);

    expect(verification.verdict).toBe('partial');
    const contact = objectOf(verification, 'Contact');
    expect(contact.linksChecked).toBe(3);
    expect(contact.linksBroken).toBe(2);
    expect(contact.brokenLinks).toEqual(
      expect.arrayContaining([
        {
          recordId: tid('003', 1),
          field: 'AccountId',
          expected: tid('001', 1),
          found: tid('001', 7),
        },
        { recordId: tid('003', 2), field: 'ReportsToId', expected: tid('003', 1), found: null },
      ]),
    );
  });

  it('leaves out of the check a lookup the run was told to leave out, and one it wrote rows again without', async () => {
    const { source, run } = scenario();
    const emptied = fakeOrg({
      Account: {
        fields: ACCOUNT_FIELDS,
        rows: new Map([[tid('001', 1), targetRow(tid('001', 1), { ParentId: tid('001', 9) })]]),
      },
      Contact: {
        fields: CONTACT_FIELDS,
        rows: new Map([
          [tid('003', 1), targetRow(tid('003', 1))],
          [tid('003', 2), targetRow(tid('003', 2), { AccountId: tid('001', 1) })],
        ]),
      },
    });
    const verification = await new RunVerifier({ target: emptied, source }).verify(
      {
        ...run,
        fieldExclusions: { Contact: ['ReportsToId'] },
        writtenWithout: writtenWithoutByObject([
          { objectApiName: 'Contact', fields: [{ field: 'AccountId' }] },
        ]),
      },
      NO_WAIT,
    );

    expect(verification.verdict).toBe('verified');
    expect(objectOf(verification, 'Contact')).toMatchObject({ linksChecked: 1, linksBroken: 0 });
  });

  describe('a lookup some rows of an object were written again without', () => {
    /**
     * Three contacts of one account, the first written again without it, the
     * target having refused it there; `emptied` found without it, `changed`
     * modified since the run.
     */
    async function verified(
      emptied: readonly number[],
      changed: readonly number[],
      writtenWithout: RunToVerify['writtenWithout'],
      refused: string[] = [],
      said: Partial<RunToVerify> = {},
    ): Promise<ForgeRunVerification> {
      const numbers = [1, 2, 3];
      const target = fakeOrg({
        Contact: {
          fields: CONTACT_FIELDS,
          refused,
          rows: new Map(
            numbers.map((n) => [
              tid('003', n),
              targetRow(tid('003', n), {
                AccountId: emptied.includes(n) ? null : tid('001', 1),
                ...(changed.includes(n) ? { LastModifiedDate: AFTER_END } : {}),
              }),
            ]),
          ),
        },
      });
      const source = fakeOrg({
        Contact: {
          fields: CONTACT_FIELDS,
          rows: new Map(
            numbers.map((n) => [sid('003', n), { Id: sid('003', n), AccountId: sid('001', 1) }]),
          ),
        },
      });
      return new RunVerifier({ target, source }).verify(
        {
          records: [{ objectApiName: 'Contact', ids: numbers.map((n) => tid('003', n)) }],
          remapTable: Object.fromEntries([
            [sid('001', 1), tid('001', 1)],
            ...numbers.map((n) => [sid('003', n), tid('003', n)]),
          ]),
          runEndedAt: new Date(RUN_END),
          ...(writtenWithout ? { writtenWithout } : {}),
          ...said,
        },
        NO_WAIT,
      );
    }
    const onOne = writtenWithoutByObject([
      { objectApiName: 'Contact', fields: [{ field: 'AccountId', rows: 1 }] },
    ]);

    it('leaves out the record it is empty on since the run, and counts those emptied since, the field named', async () => {
      const asLeft = await verified([1], [], onOne);
      expect(asLeft.verdict).toBe('verified');
      expect(objectOf(asLeft, 'Contact')).toMatchObject({ linksChecked: 2, linksBroken: 0 });
      expect(objectOf(asLeft, 'Contact')).not.toHaveProperty('emptyPerhapsByTheRun');

      const emptiedSince = await verified([1, 2, 3], [2, 3], onOne);
      expect(emptiedSince.verdict).toBe('partial');
      expect(objectOf(emptiedSince, 'Contact')).toMatchObject({
        linksChecked: 2,
        linksBroken: 2,
        brokenLinks: [{ recordId: tid('003', 2) }, { recordId: tid('003', 3) }],
        emptyPerhapsByTheRun: ['AccountId'],
      });
    });

    it('counts them all where more are empty than the run said, no record changed', async () => {
      const verification = await verified([1, 2], [], onOne);

      expect(verification.verdict).toBe('partial');
      expect(objectOf(verification, 'Contact')).toMatchObject({
        linksChecked: 3,
        linksBroken: 2,
        emptyPerhapsByTheRun: ['AccountId'],
      });
    });

    it.each([
      ['its date unmoved', []],
      ['changed since', [2]],
    ])(
      'counts one emptied since, %s, beside the one a lookup filter refused, which the run names',
      async (_, changed) => {
        const verification = await verified([1, 2], changed, onOne, [], {
          leftEmptyByFilter: [
            { objectApiName: 'Contact', field: 'AccountId', recordIds: [tid('003', 1)] },
          ],
        });

        expect(verification.verdict).toBe('partial');
        expect(objectOf(verification, 'Contact')).toMatchObject({
          linksChecked: 3,
          linksBroken: 1,
          brokenLinks: [{ recordId: tid('003', 2) }],
          linksLeftEmptyByFilter: 1,
        });
        // The run says which it left empty: it left no other.
        expect(objectOf(verification, 'Contact')).not.toHaveProperty('emptyPerhapsByTheRun');
      },
    );

    it('takes off what it names of records that are not empty any more, or are not read', async () => {
      const verification = await verified([2], [], onOne, [], {
        leftEmptyByFilter: [
          { objectApiName: 'Contact', field: 'AccountId', recordIds: [tid('003', 9)] },
        ],
      });

      expect(verification.verdict).toBe('partial');
      expect(objectOf(verification, 'Contact')).toMatchObject({ linksBroken: 1 });
    });

    it('leaves out one a rule refused, which the run names nowhere, beside those a filter refused once every record was there', async () => {
      const fields = [
        { field: 'AccountId', rows: 1, refusedBy: 'validation-rule' as const },
        { field: 'AccountId', rows: 1, refusedBy: 'lookup-filter' as const },
      ];
      const results = [{ objectApiName: 'Contact', fields }];
      const said: Partial<RunToVerify> = {
        writtenWithoutUnnamed: refusedOtherThanByFilter(results),
        // The third was written with its account owed, which the filter refused later.
        leftEmptyByFilter: [
          {
            objectApiName: 'Contact',
            field: 'AccountId',
            recordIds: [tid('003', 2), tid('003', 3)],
          },
        ],
      };
      expect(said.writtenWithoutUnnamed).toEqual({ Contact: { AccountId: 1 } });

      const verification = await verified([1, 2, 3], [], writtenWithoutByObject(results), [], said);

      expect(verification.verdict).toBe('verified');
      expect(objectOf(verification, 'Contact')).toMatchObject({
        linksBroken: 0,
        linksLeftEmptyByFilter: 2,
      });
    });

    it('counts them where nothing says whether their record changed since', async () => {
      const verification = await verified([1], [], onOne, ['LastModifiedDate', 'SystemModstamp']);

      expect(verification.verdict).toBe('partial');
      expect(objectOf(verification, 'Contact')).toMatchObject({
        linksBroken: 1,
        emptyPerhapsByTheRun: ['AccountId'],
      });
    });

    it('leaves them out whatever changed since once every row was written without it', async () => {
      const every = writtenWithoutByObject(
        [
          {
            objectApiName: 'Contact',
            fields: [
              { field: 'AccountId', rows: 2 },
              { field: 'AccountId', rows: 1 },
            ],
          },
        ],
        new Map([['Contact', 3]]),
      );
      expect(every).toEqual({ Contact: { AccountId: 'all' } });

      const verification = await verified([1, 2, 3], [2, 3], every);

      expect(verification.verdict).toBe('verified');
      expect(objectOf(verification, 'Contact')).toMatchObject({ linksChecked: 0, linksBroken: 0 });
    });

    it('counts on how many rows each field was left out, and says some of a summary that does not', () => {
      const rows = (of: number | undefined) => [
        { objectApiName: 'Contact', fields: [{ field: 'AccountId', rows: of }] },
      ];

      expect(writtenWithoutByObject(rows(2), new Map([['Contact', 3]]))).toEqual({
        Contact: { AccountId: 2 },
      });
      expect(writtenWithoutByObject(rows(undefined), new Map([['Contact', 3]]))).toEqual({
        Contact: { AccountId: 'some' },
      });
      const created = [{ objectApiName: 'Contact', count: 2 }];
      expect(writtenWithoutByObject(rows(2), rowsCreated(created, 0))).toEqual({
        Contact: { AccountId: 'all' },
      });
      // Of a run that wrote over records too, the two may be those.
      expect(writtenWithoutByObject(rows(2), rowsCreated(created, 1))).toEqual({
        Contact: { AccountId: 2 },
      });
    });
  });

  it('leaves out a lookup of an object and a field named in another case than the org spells them, as the run does', async () => {
    const { source, run } = scenario();
    const emptied = contactsPointing([tid('001', 1), null], [null, null]);

    const verification = await new RunVerifier({ target: emptied, source }).verify(
      {
        ...run,
        records: [run.records[0]],
        fieldExclusions: { contact: ['accountid', 'REPORTSTOID'] },
      },
      NO_WAIT,
    );

    expect(verification.verdict).toBe('verified');
    expect(objectOf(verification, 'Contact')).toMatchObject({ linksChecked: 0, linksBroken: 0 });
  });

  it('names the lookups found empty of a run nothing says the choices of, and counts them all the same', async () => {
    const { source, run } = scenario();
    const emptied = contactsPointing([null, null], [null, tid('003', 1)]);
    const contacts = { ...run, records: [run.records[0]] };

    const unknown = await new RunVerifier({ target: emptied, source }).verify(
      { ...contacts, leftOutUnknown: true },
      NO_WAIT,
    );
    const known = await new RunVerifier({ target: emptied, source }).verify(contacts, NO_WAIT);

    expect(unknown.verdict).toBe('partial');
    expect(objectOf(unknown, 'Contact')).toMatchObject({
      linksBroken: 2,
      emptyPerhapsByTheRun: ['AccountId'],
    });
    expect(objectOf(known, 'Contact').linksBroken).toBe(2);
    expect(objectOf(known, 'Contact')).not.toHaveProperty('emptyPerhapsByTheRun');
  });

  it('counts as left by the run the empty lookups of an object read whole, as many as it said, and any other count as broken, the field named', async () => {
    const { source, run } = scenario();
    const emptied = contactsPointing([null, null], [null, tid('003', 1)]);
    const verified = async (
      AccountId: LeftEmptyCount,
      options: Partial<RunVerifyOptions> = {},
    ): Promise<ForgeVerificationObject> =>
      objectOf(
        await new RunVerifier({ target: emptied, source }).verify(
          {
            ...run,
            records: [run.records[0]],
            leftEmptyOnSome: { Contact: { AccountId } },
          },
          { ...NO_WAIT, ...options },
        ),
        'Contact',
      );

    const whole = await verified(2);
    expect(whole).toMatchObject({ linksLeftEmptyByTheRun: 2, linksBroken: 0 });
    expect(whole).not.toHaveProperty('emptyPerhapsByTheRun');

    for (const said of [1, 3, 'some'] as const) {
      const counted = await verified(said);
      expect(counted).toMatchObject({ linksBroken: 2, emptyPerhapsByTheRun: ['AccountId'] });
      expect(counted).not.toHaveProperty('linksLeftEmptyByTheRun');
    }
    // One record of the two read: the count is of both.
    expect(await verified(1, { linkSample: 1 })).toMatchObject({
      linksBroken: 1,
      emptyPerhapsByTheRun: ['AccountId'],
    });
  });

  it('expects of a lookup what the run wrote under its name, a value of its own included', async () => {
    const { source, run } = scenario();
    // Both contacts hang from the account the run was told to give them.
    const target = contactsPointing([tid('001', 9), tid('001', 9)], [null, tid('003', 1)]);

    const verification = await new RunVerifier({ target, source }).verify(
      {
        ...run,
        records: [run.records[0]],
        writtenAs: (_object, row) => ({ ...row, AccountId: sid('001', 9) }),
      },
      NO_WAIT,
    );

    expect(verification.verdict).toBe('verified');
    expect(objectOf(verification, 'Contact').linksBroken).toBe(0);
  });

  it('checks a lookup the run wrote under another name in the target under that name', async () => {
    const { source, run } = scenario();
    const renamed = fakeOrg({
      Contact: {
        fields: [
          { name: 'Id', type: 'id' },
          { name: 'Company__c', type: 'reference', createable: true, updateable: true },
        ],
        rows: new Map([
          [tid('003', 1), targetRow(tid('003', 1), { Company__c: tid('001', 1) })],
          [tid('003', 2), targetRow(tid('003', 2), { Company__c: tid('001', 9) })],
        ]),
      },
    });
    const verification = await new RunVerifier({ target: renamed, source }).verify(
      {
        ...run,
        records: [run.records[0]],
        fieldMappings: { Contact: { AccountId: 'Company__c' } },
      },
      NO_WAIT,
    );

    const contact = objectOf(verification, 'Contact');
    expect(contact.linksChecked).toBe(2);
    expect(contact.brokenLinks).toEqual([
      {
        recordId: tid('003', 2),
        field: 'Company__c',
        expected: tid('001', 1),
        found: tid('001', 9),
      },
    ]);
  });

  it('expects under a name another lookup is written the record that one names, the name’s own where it is empty', async () => {
    const { source, run } = scenario();
    const target = fakeOrg({
      Contact: {
        fields: CONTACT_FIELDS,
        rows: new Map([
          [tid('003', 1), targetRow(tid('003', 1), { AccountId: tid('001', 1) })],
          // Its own account, tid('001', 1), gave way to the contact it reports to.
          [tid('003', 2), targetRow(tid('003', 2), { AccountId: tid('003', 1) })],
        ]),
      },
    });
    const verification = await new RunVerifier({ target, source }).verify(
      {
        ...run,
        records: [run.records[0]],
        fieldMappings: { Contact: { ReportsToId: 'AccountId' } },
      },
      NO_WAIT,
    );

    expect(objectOf(verification, 'Contact')).toMatchObject({ linksChecked: 2, linksBroken: 0 });
  });

  it('checks the lookups of a sample of each object, twenty records by default', async () => {
    const ids = Array.from({ length: 30 }, (_, i) => i + 1);
    const target = fakeOrg({
      Contact: {
        fields: CONTACT_FIELDS,
        rows: new Map(
          ids.map((n) => [tid('003', n), targetRow(tid('003', n), { AccountId: tid('001', 1) })]),
        ),
      },
    });
    const source = fakeOrg({
      Contact: {
        fields: CONTACT_FIELDS,
        rows: new Map(
          ids.map((n) => [sid('003', n), { Id: sid('003', n), AccountId: sid('001', 1) }]),
        ),
      },
    });
    const verification = await new RunVerifier({ target, source }).verify(
      {
        records: [{ objectApiName: 'Contact', ids: ids.map((n) => tid('003', n)) }],
        remapTable: Object.fromEntries([
          [sid('001', 1), tid('001', 1)],
          ...ids.map((n) => [sid('003', n), tid('003', n)]),
        ]),
        runEndedAt: new Date(RUN_END),
      },
      NO_WAIT,
    );

    expect(objectOf(verification, 'Contact').linksChecked).toBe(20);
    expect(source.asked.queries).toHaveLength(1);
  });

  describe('the records whose lookups are checked', () => {
    /**
     * A run of 500 contacts under one account, each written with its account
     * but the last: a second pass, or the resume of a run, writes the end of
     * an object, and left its lookup empty there.
     */
    function fiveHundred() {
      const ids = Array.from({ length: 500 }, (_, i) => i + 1);
      const target = fakeOrg({
        Contact: {
          fields: CONTACT_FIELDS,
          rows: new Map(
            ids.map((n) => [
              tid('003', n),
              targetRow(tid('003', n), { AccountId: n === 500 ? null : tid('001', 1) }),
            ]),
          ),
        },
      });
      const source = fakeOrg({
        Contact: {
          fields: CONTACT_FIELDS,
          rows: new Map(
            ids.map((n) => [sid('003', n), { Id: sid('003', n), AccountId: sid('001', 1) }]),
          ),
        },
      });
      const run: RunToVerify = {
        records: [{ objectApiName: 'Contact', ids: ids.map((n) => tid('003', n)) }],
        remapTable: Object.fromEntries([
          [sid('001', 1), tid('001', 1)],
          ...ids.map((n) => [sid('003', n), tid('003', n)]),
        ]),
        runEndedAt: new Date(RUN_END),
      };
      return { target, source, run };
    }

    /** The source ids a verification read the lookups of, in the order it asked. */
    const sampledIn = (source: ReturnType<typeof fakeOrg>): string[] =>
      [...source.asked.queries[0].matchAll(/'(\w+)'/g)].map((m) => m[1]);

    it('sees a lookup left empty on the last record of 500, where the first twenty never looked', async () => {
      const { target, source, run } = fiveHundred();

      const verification = await new RunVerifier({ target, source }).verify(run, NO_WAIT);

      expect(verification.verdict).toBe('partial');
      const contact = objectOf(verification, 'Contact');
      expect(contact.linksChecked).toBe(20);
      expect(contact.brokenLinks).toEqual([
        { recordId: tid('003', 500), field: 'AccountId', expected: tid('001', 1), found: null },
      ]);
      // As many records as before, read in one query.
      expect(source.asked.queries).toHaveLength(1);
    });

    it('spreads its twenty over the records the run mapped, never fewer for those it did not', async () => {
      // Half the run's records have no source row in its id map: spread over
      // every record and then kept to the mapped ones, the sample checked ten.
      const { target, source, run } = fiveHundred();
      const unmapped = Array.from({ length: 250 }, (_, i) => sid('003', 2 * i + 1));
      const remapTable = Object.fromEntries(
        Object.entries(run.remapTable).filter(([sourceId]) => !unmapped.includes(sourceId)),
      );

      const verification = await new RunVerifier({ target, source }).verify(
        { ...run, remapTable },
        NO_WAIT,
      );

      expect(objectOf(verification, 'Contact').linksChecked).toBe(20);
      const sampled = sampledIn(source);
      expect(sampled).toHaveLength(20);
      expect(sampled.filter((id) => unmapped.includes(id))).toEqual([]);
      expect(sampled.at(-1)).toBe(sid('003', 500));
    });

    it('takes the first record, the last, and the others at even steps between, the same each time', async () => {
      const { target, source, run } = fiveHundred();
      await new RunVerifier({ target, source }).verify(run, NO_WAIT);
      const again = fiveHundred();
      await new RunVerifier({ target: again.target, source: again.source }).verify(
        again.run,
        NO_WAIT,
      );

      const sampled = sampledIn(source);
      expect(sampled).toHaveLength(20);
      expect(sampled[0]).toBe(sid('003', 1));
      expect(sampled.at(-1)).toBe(sid('003', 500));
      const positions = sampled.map((id) => Number(id.slice(3, 15)));
      const steps = positions.slice(1).map((at, i) => at - positions[i]);
      expect(Math.max(...steps) - Math.min(...steps)).toBeLessThanOrEqual(1);
      expect(sampledIn(again.source)).toEqual(sampled);
    });
  });

  it('lists the records modified since the run, with who did, and keeps the verdict on what is there', async () => {
    const { source, run } = scenario();
    const touched = fakeOrg({
      Account: {
        fields: ACCOUNT_FIELDS,
        rows: new Map([
          [
            tid('001', 1),
            targetRow(tid('001', 1), {
              ParentId: tid('001', 9),
              LastModifiedDate: AFTER_END,
              LastModifiedById: OTHER_USER,
            }),
          ],
        ]),
      },
      Contact: {
        fields: CONTACT_FIELDS,
        rows: new Map([
          [tid('003', 1), targetRow(tid('003', 1), { AccountId: tid('001', 1) })],
          [
            tid('003', 2),
            targetRow(tid('003', 2), {
              AccountId: tid('001', 1),
              ReportsToId: tid('003', 1),
              LastModifiedDate: AFTER_END,
            }),
          ],
        ]),
      },
    });
    const verification = await new RunVerifier({ target: touched, source }).verify(
      // What a removal of the run left on the contact, once it gave it back:
      // its doing, not a change since the run.
      { ...run, removalStamps: { [tid('003', 2)]: AFTER_END } },
      NO_WAIT,
    );

    expect(verification.verdict).toBe('verified');
    expect(objectOf(verification, 'Account')).toMatchObject({
      changed: 1,
      changedRecords: [
        { recordId: tid('001', 1), modifiedAt: AFTER_END, modifiedById: OTHER_USER },
      ],
    });
    expect(objectOf(verification, 'Contact').changed).toBe(0);
  });

  it('dates a run the target did not date by when it was recorded, read on the org clock', async () => {
    const { source, run } = scenario();
    // The org runs five minutes ahead: a record modified a minute after the
    // run was recorded on this machine reads, on the org's clock, as written
    // during it.
    const recorded = new Date(Date.now() - 60 * 60_000);
    const orgAhead = 5 * 60_000;
    const modified = new Date(recorded.getTime() + orgAhead + 60_000).toISOString();
    const org = fakeOrg({
      Account: {
        fields: ACCOUNT_FIELDS,
        rows: new Map([[tid('001', 1), targetRow(tid('001', 1), { LastModifiedDate: modified })]]),
      },
    });
    org.serverTime = async () => new Date(Date.now() + orgAhead).toISOString();
    const verification = await new RunVerifier({ target: org, source }).verify(
      { ...run, records: [run.records[1]], runEndedAt: undefined, runRecordedAt: recorded },
      NO_WAIT,
    );
    expect(objectOf(verification, 'Account').changed).toBe(1);

    org.serverTime = async () => new Date(Date.now()).toISOString();
    const late = new Date(recorded.getTime() + 5_000).toISOString();
    const quiet = fakeOrg({
      Account: {
        fields: ACCOUNT_FIELDS,
        rows: new Map([[tid('001', 1), targetRow(tid('001', 1), { LastModifiedDate: late })]]),
      },
    });
    const within = await new RunVerifier({ target: quiet, source }).verify(
      { ...run, records: [run.records[1]], runEndedAt: undefined, runRecordedAt: recorded },
      NO_WAIT,
    );
    expect(objectOf(within, 'Account').changed).toBe(0);
  });

  it('pauses before the first reading, and reads again until two readings agree', async () => {
    const { target, source, run } = scenario();
    const events: string[] = [];
    const sleep = vi.fn(async (ms: number) => {
      events.push(`sleep ${ms}`);
    });
    const query = target.query;
    target.query = async (soql) => {
      events.push('query');
      return query(soql);
    };
    const verification = await new RunVerifier({ target, source }).verify(run, {
      sleep,
      intervalMs: 1_500,
    });

    expect(verification.attempts).toBe(2);
    expect(events[0]).toBe('sleep 1500');
    expect(events.filter((e) => e.startsWith('sleep'))).toHaveLength(2);
  });

  it('says unstable when no two readings agree within the attempts, as a flow still writing would leave them', async () => {
    const { source, run } = scenario();
    let stamp = Date.parse(AFTER_END);
    const rows = new Map([[tid('001', 1), targetRow(tid('001', 1), { ParentId: tid('001', 9) })]]);
    const moving = fakeOrg({ Account: { fields: ACCOUNT_FIELDS, rows } });
    const query = moving.query;
    moving.query = async (soql) => {
      stamp += 1_000;
      rows.set(tid('001', 1), {
        ...rows.get(tid('001', 1)),
        LastModifiedDate: new Date(stamp).toISOString(),
      });
      return query(soql);
    };
    const verification = await new RunVerifier({ target: moving, source }).verify(
      { ...run, records: [run.records[1]] },
      NO_WAIT,
    );

    expect(verification.verdict).toBe('unstable');
    expect(verification.attempts).toBe(3);
    expect(objectOf(verification, 'Account').changed).toBe(1);
  });

  it('checks no lookup when the org the run read from cannot be read, and says why', async () => {
    const { target, run } = scenario();
    const verification = await new RunVerifier({
      target,
      source: { unavailable: 'The org this run read from is no longer registered.' },
    }).verify(run, NO_WAIT);

    expect(verification.verdict).toBe('partial');
    expect(verification.linksUnchecked).toBe('The org this run read from is no longer registered.');
    expect(objectOf(verification, 'Contact')).toMatchObject({ present: 2, linksChecked: 0 });
  });

  it('says why an object could not be read, and judges nothing of it', async () => {
    const { source, run } = scenario();
    const org = fakeOrg({
      Account: {
        fields: ACCOUNT_FIELDS,
        rows: new Map([[tid('001', 1), targetRow(tid('001', 1), { ParentId: tid('001', 9) })]]),
      },
    });
    const verification = await new RunVerifier({ target: org, source }).verify(run, NO_WAIT);

    expect(verification.verdict).toBe('partial');
    expect(objectOf(verification, 'Contact').error).toBe(
      "INVALID_TYPE: sObject type 'Contact' is not supported.",
    );
    expect(objectOf(verification, 'Account').present).toBe(1);
  });

  it('reads an object that keeps no LastModifiedDate by its system stamp', async () => {
    const { source, run } = scenario();
    const org = fakeOrg({
      Account: {
        fields: ACCOUNT_FIELDS,
        rows: new Map([
          [
            tid('001', 1),
            targetRow(tid('001', 1), { ParentId: tid('001', 9), SystemModstamp: AFTER_END }),
          ],
        ]),
        refused: ['LastModifiedDate'],
      },
    });
    const verification = await new RunVerifier({ target: org, source }).verify(
      { ...run, records: [run.records[1]] },
      NO_WAIT,
    );

    expect(objectOf(verification, 'Account')).toMatchObject({
      present: 1,
      changed: 1,
      changedRecords: [{ recordId: tid('001', 1), modifiedAt: AFTER_END }],
    });
  });

  it('adds up a verification for the audit trail, counts only', async () => {
    const { target, source, run } = scenario();
    const verification = await new RunVerifier({ target, source }).verify(run, NO_WAIT);
    expect(verificationTotals(verification)).toEqual({
      expected: 3,
      present: 3,
      deleted: 0,
      notVisible: 0,
      changed: 0,
      linksChecked: 4,
      linksBroken: 0,
      attempts: 2,
    });
  });
});

/*
 * Cases whose asset lookups the target took its own way. Run on a large
 * client sandbox, a verification said `partial` with eighteen broken links on
 * cases: fourteen asset lookups a lookup filter of the target refused, which
 * the run left empty and said so, and four pointing at assets the target's
 * automation created during the run.
 */
describe('RunVerifier — lookups the target explains', () => {
  const RUN_START = '2026-10-01T09:50:00.000Z';
  const DURING = '2026-10-01T09:55:00.000+0000';
  const BEFORE = '2026-10-01T08:00:00.000+0000';
  const CASE_FIELDS = [
    { name: 'Id', type: 'id' },
    { name: 'CreatedById', type: 'reference', referenceTo: ['User'] },
    {
      name: 'AssetId',
      type: 'reference',
      createable: true,
      updateable: true,
      referenceTo: ['Asset'],
    },
    {
      name: 'Cloned_Risk__c',
      type: 'reference',
      createable: true,
      updateable: true,
      referenceTo: ['Asset'],
    },
  ];
  const ASSET_FIELDS = [
    { name: 'Id', type: 'id' },
    { name: 'CreatedById', type: 'reference' },
    { name: 'CreatedDate', type: 'datetime' },
  ];
  const ASSET = tid('02i', 1);
  const SOURCE_ASSET = sid('02i', 1);

  /**
   * Cases of the run, each as the target holds it now, and the assets the
   * target holds: each case pointed at the run's asset in the source.
   */
  function cases(
    now: Array<Record<string, unknown>>,
    assets: Array<{ id: string; by: string; at: string }> = [],
  ) {
    const ids = now.map((_, i) => tid('500', i + 1));
    const target = fakeOrg({
      Case: {
        fields: CASE_FIELDS,
        rows: new Map(
          now.map((fields, i) => [ids[i], targetRow(ids[i], { CreatedById: RUN_USER, ...fields })]),
        ),
      },
      Asset: {
        fields: ASSET_FIELDS,
        rows: new Map([
          [ASSET, { Id: ASSET, CreatedById: RUN_USER, CreatedDate: DURING }],
          ...assets.map(
            ({ id, by, at }) => [id, { Id: id, CreatedById: by, CreatedDate: at }] as const,
          ),
        ]),
      },
    });
    const source = fakeOrg({
      Case: {
        fields: CASE_FIELDS,
        rows: new Map(
          now.map((_, i) => [
            sid('500', i + 1),
            { Id: sid('500', i + 1), AssetId: SOURCE_ASSET, Cloned_Risk__c: SOURCE_ASSET },
          ]),
        ),
      },
    });
    const run: RunToVerify = {
      records: [{ objectApiName: 'Case', ids }],
      remapTable: {
        [SOURCE_ASSET]: ASSET,
        ...Object.fromEntries(ids.map((id, i) => [sid('500', i + 1), id])),
      },
      runStartedAt: new Date(RUN_START),
      runEndedAt: new Date(RUN_END),
    };
    return { target, source, run, ids };
  }

  it('counts a lookup the run left empty on a lookup filter’s refusal apart, never as broken', async () => {
    const { target, source, run, ids } = cases([
      { AssetId: null, Cloned_Risk__c: ASSET },
      { AssetId: null, Cloned_Risk__c: ASSET },
    ]);

    const verification = await new RunVerifier({ target, source }).verify(
      {
        ...run,
        leftEmptyByFilter: [{ objectApiName: 'Case', field: 'AssetId', recordIds: [ids[0]] }],
      },
      NO_WAIT,
    );

    const object = objectOf(verification, 'Case');
    // The second case's asset was not left empty by the run: it broke.
    expect(object).toMatchObject({ linksChecked: 4, linksBroken: 1, linksLeftEmptyByFilter: 1 });
    expect(object.brokenLinks).toEqual([
      { recordId: ids[1], field: 'AssetId', expected: ASSET, found: null },
    ]);
    expect(object.explainedLinks).toEqual([
      { recordId: ids[0], field: 'AssetId', expected: ASSET, found: null, cause: 'lookup-filter' },
    ]);
    expect(verification.verdict).toBe('partial');
  });

  it('is verified when only lookups the target explains are left, and says how many', async () => {
    const automation = tid('02i', 2);
    const { target, source, run, ids } = cases(
      [
        { AssetId: null, Cloned_Risk__c: automation },
        { AssetId: ASSET, Cloned_Risk__c: ASSET },
      ],
      [{ id: automation, by: RUN_USER, at: DURING }],
    );

    const verification = await new RunVerifier({ target, source }).verify(
      {
        ...run,
        leftEmptyByFilter: [{ objectApiName: 'Case', field: 'AssetId', recordIds: [ids[0]] }],
      },
      NO_WAIT,
    );

    expect(verification.verdict).toBe('verified');
    expect(objectOf(verification, 'Case')).toMatchObject({
      linksChecked: 4,
      linksBroken: 0,
      linksLeftEmptyByFilter: 1,
      linksSetByAutomation: 1,
    });
    expect(verificationTotals(verification)).toMatchObject({
      linksBroken: 0,
      linksLeftEmptyByFilter: 1,
      linksSetByAutomation: 1,
    });
  });

  it('says a lookup the target’s automation set when it points at a record the run’s user created during the run', async () => {
    const automation = tid('02i', 2);
    const { target, source, run, ids } = cases(
      [{ AssetId: ASSET, Cloned_Risk__c: automation }],
      [{ id: automation, by: RUN_USER, at: DURING }],
    );

    const verification = await new RunVerifier({ target, source }).verify(run, NO_WAIT);

    expect(objectOf(verification, 'Case').explainedLinks).toEqual([
      {
        recordId: ids[0],
        field: 'Cloned_Risk__c',
        expected: ASSET,
        found: automation,
        cause: 'automation',
      },
    ]);
    expect(target.asked.queries).toContain(
      `SELECT Id, CreatedById, CreatedDate FROM Asset WHERE Id IN ('${automation}')`,
    );
  });

  it('keeps as broken a lookup pointing at a record someone else created, one created before the run, or one the run created', async () => {
    const someoneElse = tid('02i', 3);
    const before = tid('02i', 4);
    const otherOfTheRun = tid('02i', 5);
    const { target, source, run } = cases(
      [
        { AssetId: ASSET, Cloned_Risk__c: someoneElse },
        { AssetId: ASSET, Cloned_Risk__c: before },
        { AssetId: ASSET, Cloned_Risk__c: otherOfTheRun },
      ],
      [
        { id: someoneElse, by: OTHER_USER, at: DURING },
        { id: before, by: RUN_USER, at: BEFORE },
        { id: otherOfTheRun, by: RUN_USER, at: DURING },
      ],
    );

    const verification = await new RunVerifier({ target, source }).verify(
      { ...run, remapTable: { ...run.remapTable, [sid('02i', 5)]: otherOfTheRun } },
      NO_WAIT,
    );

    const object = objectOf(verification, 'Case');
    expect(object).toMatchObject({ linksBroken: 3 });
    expect(object.linksSetByAutomation).toBeUndefined();
    expect(verification.verdict).toBe('partial');
  });

  it('keeps as broken a lookup pointing elsewhere when the run’s first write is not known', async () => {
    const automation = tid('02i', 2);
    const { target, source, run } = cases(
      [{ AssetId: ASSET, Cloned_Risk__c: automation }],
      [{ id: automation, by: RUN_USER, at: DURING }],
    );

    const verification = await new RunVerifier({ target, source }).verify(
      { ...run, runStartedAt: undefined },
      NO_WAIT,
    );

    expect(objectOf(verification, 'Case')).toMatchObject({ linksBroken: 1 });
  });

  describe('the records of an object the run’s user created in the run’s window', () => {
    /** When the run began, by the org's clock: an hour before it ended. */
    const RUN_START = '2026-10-01T09:00:00.000Z';

    /**
     * The scenario's target, its records created by the run's user during
     * the run, and `twice` more contacts beside them, created by the same
     * user in the same window: a call the run wrote again.
     *
     * @param copiedAt - When the org dated those more contacts.
     */
    function withCopies(twice: number, copiedAt = '2026-10-01T09:30:00.000+0000') {
      const { target, source, run } = scenario();
      const created = { CreatedById: RUN_USER, CreatedDate: '2026-10-01T09:30:00.000+0000' };
      const copy = { ...created, CreatedDate: copiedAt };
      const rowsOf = (object: string): Array<Record<string, unknown>> =>
        object === 'Contact'
          ? [created, created, ...Array.from({ length: twice }, () => copy)]
          : [created];
      const answered = target.query;
      const counts: string[] = [];
      target.query = vi.fn(async (soql: string) => {
        const count =
          /^SELECT COUNT\(\) FROM (\w+) WHERE CreatedById = '(\w+)' AND CreatedDate >= (\S+) AND CreatedDate <= (\S+)$/.exec(
            soql,
          );
        if (!count) {
          if (/^SELECT Id, CreatedById FROM/.test(soql)) {
            const id = /IN \('(\w+)'\)/.exec(soql)?.[1] ?? '';
            return { totalSize: 1, records: [{ Id: id, CreatedById: RUN_USER }] };
          }
          return answered(soql);
        }
        counts.push(soql);
        const [, object, user, from, to] = count;
        const rows = rowsOf(object).filter(
          (row) =>
            row.CreatedById === user &&
            Date.parse(String(row.CreatedDate)) >= Date.parse(from) &&
            Date.parse(String(row.CreatedDate)) <= Date.parse(to),
        );
        return { totalSize: rows.length, records: [] };
      });
      return { target, source, run: { ...run, runStartedAt: new Date(RUN_START) }, counts };
    }

    it('says how many more the target holds than the run read back, and is not verified', async () => {
      const { target, source, run, counts } = withCopies(200);

      const verification = await new RunVerifier({ target, source }).verify(run, NO_WAIT);

      expect(objectOf(verification, 'Contact')).toMatchObject({ present: 2, moreInTheWindow: 200 });
      expect(objectOf(verification, 'Account').moreInTheWindow).toBeUndefined();
      expect(verification.verdict).toBe('partial');
      expect(counts[0]).toBe(
        `SELECT COUNT() FROM Contact WHERE CreatedById = '${RUN_USER}' AND CreatedDate >= 2026-10-01T08:59:50Z AND CreatedDate <= 2026-10-01T10:00:00Z`,
      );
    });

    it('counts no contact the run’s user made by hand five seconds after the run’s last write, which it would say was created during the run', async () => {
      // The run's last write, by the org, was at 10:00:00. Counted up to ten
      // seconds past it, a contact made by hand at 10:00:05 read as one more
      // "created … during the run by the run's user than the run wrote", and
      // the verification was partial.
      const { target, source, run, counts } = withCopies(1, '2026-10-01T10:00:05.000+0000');

      const verification = await new RunVerifier({ target, source }).verify(run, NO_WAIT);

      expect(objectOf(verification, 'Contact').moreInTheWindow).toBeUndefined();
      expect(verification.verdict).toBe('verified');
      expect(counts[0]).toMatch(/AND CreatedDate <= 2026-10-01T10:00:00Z$/);
    });

    it('counts none of what the part before it wrote as past a run that took it up, and still counts what the run wrote twice', async () => {
      // The killed part's last contacts, four seconds before the resume's first write.
      const before = withCopies(270, '2026-10-01T08:59:56.000+0000');
      const verify = async (
        { target, source, run }: ReturnType<typeof withCopies>,
        takenUp = true,
      ) =>
        new RunVerifier({ target, source }).verify(
          { ...run, ...(takenUp ? { takenUp: true as const } : {}) },
          NO_WAIT,
        );

      const verification = await verify(before);

      expect(objectOf(verification, 'Contact').moreInTheWindow).toBeUndefined();
      expect(verification.verdict).toBe('verified');
      expect(before.counts[0]).toContain('CreatedDate >= 2026-10-01T09:00:00Z');
      expect(objectOf(await verify(withCopies(1)), 'Contact').moreInTheWindow).toBe(1);
      expect(objectOf(await verify(before, false), 'Contact').moreInTheWindow).toBe(270);
    });

    it('is verified when the run’s user created no more than the run wrote', async () => {
      const { target, source, run } = withCopies(0);

      const verification = await new RunVerifier({ target, source }).verify(run, NO_WAIT);

      expect(verification.verdict).toBe('verified');
      expect(objectOf(verification, 'Contact').moreInTheWindow).toBeUndefined();
    });

    it('counts Knowledge articles one status at a time, the org refusing a count of them all', async () => {
      const [first, second] = [tid('ka0', 1), tid('ka0', 2)];
      const created = { CreatedById: RUN_USER, CreatedDate: '2026-10-01T09:30:00.000+0000' };
      const target = fakeOrg({
        Knowledge__kav: {
          fields: [
            { name: 'Id', type: 'id' },
            { name: 'Title', type: 'string', createable: true, updateable: true },
          ],
          rows: new Map([
            [first, targetRow(first, created)],
            [second, targetRow(second, created)],
          ]),
        },
      });
      const byStatus: Record<string, number> = { Online: 2, Draft: 1, Archived: 0 };
      const answered = target.query;
      target.query = vi.fn(async (soql: string) => {
        if (!soql.startsWith('SELECT COUNT()')) return answered(soql);
        const status = / AND PublishStatus = '(\w+)'$/.exec(soql)?.[1];
        if (status === undefined) {
          throw new Error(
            'MALFORMED_QUERY: Implementation restriction: When querying or searching the ' +
              'Knowledge__kav object, you must filter using the following syntax: Id = [single ' +
              "ID], Id IN [list of ID's] or PublishStatus = [status].",
          );
        }
        return { totalSize: byStatus[status], records: [] };
      });

      const verification = await new RunVerifier({
        target,
        source: { unavailable: 'not kept' },
      }).verify(
        {
          records: [{ objectApiName: 'Knowledge__kav', ids: [first, second] }],
          remapTable: {},
          runStartedAt: new Date(RUN_START),
          runEndedAt: new Date(RUN_END),
        },
        NO_WAIT,
      );

      expect(objectOf(verification, 'Knowledge__kav')).toMatchObject({
        present: 2,
        moreInTheWindow: 1,
      });
    });

    it('counts none of the copies the target makes of an event in the calendars of its invitees', async () => {
      const event = tid('00U', 1);
      const created = { CreatedById: RUN_USER, CreatedDate: '2026-10-01T09:30:00.000+0000' };
      const target = fakeOrg({
        Event: {
          fields: [
            { name: 'Id', type: 'id' },
            { name: 'Subject', type: 'string', createable: true, updateable: true },
          ],
          rows: new Map([[event, targetRow(event, created)]]),
        },
      });
      // One event, and its copy in the calendar of each of two users.
      const counted = (soql: string) => ({
        totalSize: soql.includes('IsChild != true') ? 1 : 3,
        records: [],
      });
      const { query, queryAll } = target;
      target.query = vi.fn(async (soql: string) =>
        soql.startsWith('SELECT COUNT()') ? counted(soql) : query(soql),
      );
      target.queryAll = vi.fn(async (soql: string) =>
        soql.startsWith('SELECT COUNT()') ? counted(soql) : queryAll(soql),
      );

      const verification = await new RunVerifier({
        target,
        source: { unavailable: 'not kept' },
      }).verify(
        {
          records: [{ objectApiName: 'Event', ids: [event] }],
          remapTable: {},
          runStartedAt: new Date(RUN_START),
          runEndedAt: new Date(RUN_END),
        },
        NO_WAIT,
      );

      expect(objectOf(verification, 'Event').present).toBe(1);
      expect(objectOf(verification, 'Event').moreInTheWindow).toBeUndefined();
    });

    describe('when the org does not answer', () => {
      const DROPPED = Object.assign(new Error('request failed, reason: socket hang up'), {
        code: 'ECONNRESET',
      });

      it('says of an object that its count was not answered, never that it holds more, and is partial', async () => {
        const { target, source, run } = withCopies(200);
        const answered = target.query;
        target.query = vi.fn(async (soql: string) => {
          if (soql.startsWith('SELECT COUNT() FROM Contact')) throw DROPPED;
          return answered(soql);
        });

        const verification = await new RunVerifier({ target, source }).verify(run, NO_WAIT);

        expect(verification.verdict).toBe('partial');
        expect(objectOf(verification, 'Contact')).toMatchObject({
          present: 2,
          createdUnread: expect.stringContaining('socket hang up'),
        });
        expect(objectOf(verification, 'Contact').moreInTheWindow).toBeUndefined();
        expect(objectOf(verification, 'Account').createdUnread).toBeUndefined();
      });

      it('is verified when the org lets no one count them, as before', async () => {
        const { target, source, run } = withCopies(0);
        const answered = target.query;
        target.query = vi.fn(async (soql: string) => {
          if (soql.startsWith('SELECT COUNT()')) {
            throw new Error("INVALID_FIELD: No such column 'CreatedById'");
          }
          return answered(soql);
        });

        const verification = await new RunVerifier({ target, source }).verify(run, NO_WAIT);

        expect(verification.verdict).toBe('verified');
        expect(objectOf(verification, 'Contact').createdUnread).toBeUndefined();
      });

      it('is partial for the whole run when the user it wrote as could not be read', async () => {
        const { target, source, run } = withCopies(0);
        const answered = target.query;
        target.query = vi.fn(async (soql: string) => {
          if (/^SELECT Id, CreatedById FROM/.test(soql)) throw DROPPED;
          return answered(soql);
        });

        const verification = await new RunVerifier({ target, source }).verify(run, NO_WAIT);

        expect(verification).toMatchObject({
          verdict: 'partial',
          createdUnread: expect.stringContaining('socket hang up'),
        });
        expect(
          (
            await new RunVerifier({ target, source }).verify(
              { ...run, runUserId: RUN_USER },
              NO_WAIT,
            )
          ).verdict,
        ).toBe('verified');
      });
    });

    it('counts nothing when the run’s first write is not known', async () => {
      const { target, source, run, counts } = withCopies(200);

      const verification = await new RunVerifier({ target, source }).verify(
        { ...run, runStartedAt: undefined },
        NO_WAIT,
      );

      expect(counts).toEqual([]);
      expect(verification.verdict).toBe('verified');
    });
  });
});

/*
 * A clone of the whole org of person accounts and synced quotes, taken up and
 * verified on a scratch org: every record was there, and the verification
 * said `partial` for two reasons. The opportunity's synced quote, which such
 * a run leaves empty on purpose and says so, read as a lookup that broke; and
 * the ten contacts the platform wrote with the run's person accounts, which
 * the run links to as written with their record, read as ten more contacts
 * "created during the run by the run's user than the run wrote".
 */
describe('RunVerifier — what the run left empty, and what the platform wrote with its records', () => {
  const RUN_START = '2026-10-01T09:50:00.000Z';
  const DURING = '2026-10-01T09:55:00.000+0000';
  const BEFORE = '2026-10-01T08:00:00.000+0000';
  const stamps = (by: string, at: string) => ({
    CreatedById: by,
    CreatedDate: at,
    LastModifiedDate: BEFORE_END,
    LastModifiedById: by,
    SystemModstamp: BEFORE_END,
  });
  const ref = (name: string, referenceTo: string[], createable = true) => ({
    name,
    type: 'reference',
    createable,
    updateable: true,
    referenceTo,
  });
  const AUDIT = [
    { name: 'Id', type: 'id' },
    { name: 'CreatedById', type: 'reference', referenceTo: ['User'] },
    { name: 'CreatedDate', type: 'datetime' },
  ];
  const FIELDS = {
    Account: [...AUDIT, { name: 'Name', type: 'string', createable: true, updateable: true }],
    Contact: [...AUDIT, ref('AccountId', ['Account'])],
    // The opportunity's synced quote: set by an update alone, never on insert.
    Opportunity: [...AUDIT, ref('AccountId', ['Account']), ref('SyncedQuoteId', ['Quote'], false)],
    Quote: [...AUDIT, ref('OpportunityId', ['Opportunity'])],
    Task: [...AUDIT, ref('WhatId', ['Opportunity'])],
    OpportunityContactRole: [
      ...AUDIT,
      ref('OpportunityId', ['Opportunity']),
      ref('ContactId', ['Contact']),
    ],
    TaskRelation: [...AUDIT, ref('TaskId', ['Task']), ref('RelationId', ['Contact'])],
    EmailMessageRelation: [
      ...AUDIT,
      ref('EmailMessageId', ['EmailMessage']),
      ref('RelationId', ['Contact']),
    ],
  };
  type Name = keyof typeof FIELDS;
  const PREFIXES: Record<Name, string> = {
    Account: '001',
    Contact: '003',
    Opportunity: '006',
    Quote: '0Q0',
    Task: '00T',
    OpportunityContactRole: '00K',
    TaskRelation: '0RT',
    EmailMessageRelation: '0CZ',
  };
  type Table = Map<string, Record<string, unknown>>;

  /** The business account, the person account, and their records, by id in each org. */
  const A1 = { s: sid('001', 1), t: tid('001', 1) };
  const A2 = { s: sid('001', 2), t: tid('001', 2) };
  const C1 = { s: sid('003', 1), t: tid('003', 1) };
  /** The contact the platform wrote with the person account A2. */
  const PC2 = { s: sid('003', 2), t: tid('003', 2) };
  const O1 = { s: sid('006', 1), t: tid('006', 1) };
  const Q1 = { s: sid('0Q0', 1), t: tid('0Q0', 1) };
  const T1 = { s: sid('00T', 1), t: tid('00T', 1) };
  /** The task the platform wrote with an email the run created. */
  const T2 = { s: sid('00T', 2), t: tid('00T', 2) };
  /** The contact role the platform wrote with the opportunity, for the contact it went in with. */
  const R1 = { s: sid('00K', 1), t: tid('00K', 1) };

  /**
   * An org of `rows` per object, which also answers what a verification
   * counts of the run's window: the records of an object a user created
   * between two dates, those in the recycle bin left out, as `COUNT()` does.
   */
  function org(rows: Record<Name, Table>, deleted = new Set<string>()) {
    const faked = fakeOrg(
      Object.fromEntries(
        (Object.keys(FIELDS) as Name[]).map((name) => [
          name,
          { fields: FIELDS[name], rows: rows[name], deleted, keyPrefix: PREFIXES[name] },
        ]),
      ),
    );
    const counting = (answered: VerifiedOrg['query']) =>
      vi.fn(async (statement: string) => {
        const soql = statement.replace(LIVE_ALONE, '');
        const count =
          /^SELECT COUNT\(\) FROM (\w+) WHERE CreatedById = '(\w+)' AND CreatedDate >= (\S+) AND CreatedDate <= (\S+)(?: AND (\w+) != (null|true))?$/.exec(
            soql,
          );
        if (!count) return answered(statement);
        const [, object, user, from, to, field, value] = count;
        const created = [...(rows[object as Name]?.values() ?? [])].filter(
          (row) =>
            !deleted.has(String(row.Id)) &&
            (field === undefined || String(row[field] ?? null) !== value) &&
            row.CreatedById === user &&
            Date.parse(String(row.CreatedDate)) >= Date.parse(from) &&
            Date.parse(String(row.CreatedDate)) <= Date.parse(to),
        );
        return { totalSize: created.length, records: [] };
      });
    faked.query = counting(faked.query);
    faked.queryAll = counting(faked.queryAll);
    return faked;
  }

  const table = (...rows: Array<Record<string, unknown>>): Table =>
    new Map(rows.map((row) => [String(row.Id), row]));

  /**
   * The source, and the target as the run left it: the accounts, the contact,
   * the opportunity, its quote and the task the run wrote, as its user during
   * the run; the person account's contact and the email's task the platform
   * wrote with them, as the same user in the same window; the opportunity's
   * synced quote empty. `contacts`: more contacts in the target.
   */
  function wholeOrgClone(contacts: Array<Record<string, unknown>> = []) {
    const run = stamps(RUN_USER, DURING);
    const source = org({
      Account: table({ Id: A1.s }, { Id: A2.s }),
      Contact: table({ Id: C1.s, AccountId: A1.s }, { Id: PC2.s, AccountId: A2.s }),
      Opportunity: table({ Id: O1.s, AccountId: A1.s, SyncedQuoteId: Q1.s }),
      Quote: table({ Id: Q1.s, OpportunityId: O1.s }),
      Task: table({ Id: T1.s, WhatId: O1.s }, { Id: T2.s, WhatId: O1.s }),
      OpportunityContactRole: table({ Id: R1.s, OpportunityId: O1.s, ContactId: C1.s }),
      TaskRelation: table(),
      EmailMessageRelation: table(),
    });
    const rows: Record<Name, Table> = {
      Account: table({ Id: A1.t, ...run }, { Id: A2.t, ...run }),
      Contact: table(
        { Id: C1.t, AccountId: A1.t, ...run },
        { Id: PC2.t, AccountId: A2.t, ...run },
        ...contacts,
      ),
      Opportunity: table({ Id: O1.t, AccountId: A1.t, SyncedQuoteId: null, ...run }),
      Quote: table({ Id: Q1.t, OpportunityId: O1.t, ...run }),
      Task: table({ Id: T1.t, WhatId: O1.t, ...run }, { Id: T2.t, WhatId: O1.t, ...run }),
      OpportunityContactRole: table({ Id: R1.t, OpportunityId: O1.t, ContactId: C1.t, ...run }),
      TaskRelation: table(),
      EmailMessageRelation: table(),
    };
    const toVerify: RunToVerify = {
      records: [
        { objectApiName: 'Task', ids: [T1.t] },
        { objectApiName: 'Quote', ids: [Q1.t] },
        { objectApiName: 'Opportunity', ids: [O1.t] },
        { objectApiName: 'Contact', ids: [C1.t] },
        { objectApiName: 'Account', ids: [A1.t, A2.t] },
      ],
      remapTable: Object.fromEntries(
        [A1, A2, C1, PC2, O1, Q1, T1, T2, R1].map(({ s, t }) => [s, t]),
      ),
      runStartedAt: new Date(RUN_START),
      runEndedAt: new Date(RUN_END),
      withTheirRecord: [PC2.s, T2.s, R1.s],
      leftEmptyByTheRun: lookupsLeftEmptyByTheRun(true),
    };
    return { source, rows, run: toVerify };
  }

  it('is verified when the run left the synced quote empty as it said, and the platform wrote a contact with its person account and a task with its email', async () => {
    const { source, rows, run } = wholeOrgClone();

    const verification = await new RunVerifier({ target: org(rows), source }).verify(run, NO_WAIT);

    expect(verification.verdict).toBe('verified');
    const opportunity = objectOf(verification, 'Opportunity');
    expect(opportunity).toMatchObject({
      linksChecked: 2,
      linksBroken: 0,
      linksLeftEmptyByTheRun: 1,
    });
    expect(opportunity.explainedLinks).toEqual([
      { recordId: O1.t, field: 'SyncedQuoteId', expected: Q1.t, found: null, cause: 'run' },
    ]);
    // What the platform wrote with the run's records is the run's: expected
    // there, and never counted past what the run wrote.
    expect(objectOf(verification, 'Contact')).toMatchObject({ present: 1, withTheirRecord: 1 });
    expect(objectOf(verification, 'Contact').moreInTheWindow).toBeUndefined();
    expect(objectOf(verification, 'Task')).toMatchObject({ present: 1, withTheirRecord: 1 });
    expect(objectOf(verification, 'Task').moreInTheWindow).toBeUndefined();
    expect(objectOf(verification, 'Account').withTheirRecord).toBeUndefined();
    expect(verificationTotals(verification)).toMatchObject({
      linksBroken: 0,
      linksLeftEmptyByTheRun: 1,
    });
  });

  it('gives a line of its own, as the contacts of person accounts are counted, to the contact role the platform wrote with an opportunity the run created', async () => {
    // The run creates no contact role: the platform wrote it as it took the
    // opportunity with its contact, and the verification had no line for it,
    // neither there nor more than the run wrote.
    const { source, rows, run } = wholeOrgClone();

    const verification = await new RunVerifier({ target: org(rows), source }).verify(run, NO_WAIT);

    const roles = objectOf(verification, 'OpportunityContactRole');
    expect(roles).toMatchObject({
      expected: 0,
      present: 0,
      deleted: 0,
      notVisible: 0,
      withTheirRecord: 1,
    });
    expect(roles.moreInTheWindow).toBeUndefined();
    expect(verification.verdict).toBe('verified');
  });

  it('counts as the run’s the relation the platform wrote to the who of a task the run created, beside the one the run wrote', async () => {
    // Marked in no way as gone with its task, it was one more than the run
    // wrote, and a clone of activities was verified in part.
    const { source, rows, run } = wholeOrgClone();
    const [toItsWho, shared] = [1, 2].map((n) => ({ s: sid('0RT', n), t: tid('0RT', n) }));
    const during = stamps(RUN_USER, DURING);
    for (const [{ t }, RelationId] of [
      [toItsWho, C1.t],
      [shared, PC2.t],
    ] as const) {
      rows.TaskRelation.set(t, { Id: t, TaskId: T1.t, RelationId, ...during });
    }
    const written: RunToVerify = {
      ...run,
      records: [{ objectApiName: 'TaskRelation', ids: [shared.t] }, ...run.records],
      remapTable: { ...run.remapTable, [toItsWho.s]: toItsWho.t },
    };
    const verified = async (withTheirRecord: string[]) =>
      new RunVerifier({ target: org(rows), source }).verify(
        { ...written, withTheirRecord },
        NO_WAIT,
      );

    const verification = await verified([...(run.withTheirRecord ?? []), toItsWho.s]);

    const relations = objectOf(verification, 'TaskRelation');
    expect(relations).toMatchObject({ expected: 1, present: 1, withTheirRecord: 1 });
    expect(relations.moreInTheWindow).toBeUndefined();
    expect(verification.verdict).toBe('verified');
    // As a clone that did not say so was read.
    const unsaid = objectOf(await verified([...(run.withTheirRecord ?? [])]), 'TaskRelation');
    expect(unsaid.moreInTheWindow).toBe(1);
  });

  it('counts as nobody’s the relations the platform wrote from an email’s addresses, and a task’s to its what, beside those the run wrote', async () => {
    // Written by the run's user in its window, they read as more than the run
    // wrote: the clone of an email tied to a contact was verified in part.
    const { source, rows, run } = wholeOrgClone();
    const during = stamps(RUN_USER, DURING);
    const [byAddress, tied, doubled] = [1, 2, 3].map((n) => tid('0CZ', n));
    const [ofTheWhat, ofTheWho] = [1, 2].map((n) => tid('0RT', n));
    const email = { EmailMessageId: tid('02s', 1), ...during };
    rows.EmailMessageRelation.set(byAddress, { Id: byAddress, RelationId: null, ...email });
    rows.EmailMessageRelation.set(tied, { Id: tied, RelationId: C1.t, ...email });
    const task = { TaskId: T1.t, ...during };
    rows.TaskRelation.set(ofTheWhat, { Id: ofTheWhat, RelationId: O1.t, IsWhat: true, ...task });
    rows.TaskRelation.set(ofTheWho, { Id: ofTheWho, RelationId: C1.t, IsWhat: false, ...task });
    const written: RunToVerify = {
      ...run,
      records: [
        { objectApiName: 'EmailMessageRelation', ids: [tied] },
        { objectApiName: 'TaskRelation', ids: [ofTheWho] },
        ...run.records,
      ],
    };
    const verified = () => new RunVerifier({ target: org(rows), source }).verify(written, NO_WAIT);

    const verification = await verified();

    expect(objectOf(verification, 'EmailMessageRelation').moreInTheWindow).toBeUndefined();
    expect(objectOf(verification, 'TaskRelation').moreInTheWindow).toBeUndefined();
    expect(verification.verdict).toBe('verified');
    // One tied twice is still one more than the run wrote.
    rows.EmailMessageRelation.set(doubled, { Id: doubled, RelationId: C1.t, ...email });
    expect(objectOf(await verified(), 'EmailMessageRelation').moreInTheWindow).toBe(1);
  });

  it('counts a contact role the run’s user created in the run’s window past the one the platform wrote', async () => {
    const { source, rows, run } = wholeOrgClone();
    const another = tid('00K', 2);
    rows.OpportunityContactRole.set(another, {
      Id: another,
      OpportunityId: O1.t,
      ContactId: C1.t,
      ...stamps(RUN_USER, DURING),
    });

    const verification = await new RunVerifier({ target: org(rows), source }).verify(run, NO_WAIT);

    expect(objectOf(verification, 'OpportunityContactRole')).toMatchObject({
      withTheirRecord: 1,
      moreInTheWindow: 1,
    });
    expect(verification.verdict).toBe('partial');
  });

  it.each([
    ['refuses to list its objects', 'INSUFFICIENT_ACCESS', undefined, 'verified'],
    ['did not answer the list of them', 'SERVER_UNAVAILABLE', 'SERVER_UNAVAILABLE', 'partial'],
  ])(
    'says no line of the platform’s records when the target %s, and is partial only when it may answer once asked again',
    async (_, refusal, createdUnread, verdict) => {
      const { source, rows, run } = wholeOrgClone();
      const target = org(rows);
      target.describeGlobal = vi.fn(async () => {
        throw new Error(refusal);
      });

      const verification = await new RunVerifier({ target, source }).verify(run, NO_WAIT);

      expect(verification.objects.map((o) => o.objectApiName)).not.toContain(
        'OpportunityContactRole',
      );
      expect(verification.createdUnread).toBe(createdUnread);
      expect(verification.verdict).toBe(verdict);
    },
  );

  it('keeps as broken the synced quote of a run that does not say it leaves it empty', async () => {
    const { source, rows, run } = wholeOrgClone();

    const verification = await new RunVerifier({ target: org(rows), source }).verify(
      { ...run, leftEmptyByTheRun: lookupsLeftEmptyByTheRun(false) },
      NO_WAIT,
    );

    const opportunity = objectOf(verification, 'Opportunity');
    expect(opportunity).toMatchObject({ linksBroken: 1 });
    expect(opportunity.linksLeftEmptyByTheRun).toBeUndefined();
    expect(opportunity.brokenLinks).toEqual([
      { recordId: O1.t, field: 'SyncedQuoteId', expected: Q1.t, found: null },
    ]);
    expect(verification.verdict).toBe('partial');
  });

  it('keeps as broken a lookup the run says it leaves empty that points at another record', async () => {
    const { source, rows, run } = wholeOrgClone();
    const another = tid('0Q0', 9);
    rows.Opportunity.set(O1.t, { ...rows.Opportunity.get(O1.t), SyncedQuoteId: another });
    rows.Quote.set(another, { Id: another, ...stamps(OTHER_USER, BEFORE) });

    const verification = await new RunVerifier({ target: org(rows), source }).verify(run, NO_WAIT);

    expect(objectOf(verification, 'Opportunity').brokenLinks).toEqual([
      { recordId: O1.t, field: 'SyncedQuoteId', expected: Q1.t, found: another },
    ]);
    expect(verification.verdict).toBe('partial');
  });

  it('still counts a contact the run’s user created in the run’s window past the run’s and the one the platform wrote with its person account', async () => {
    const { source, rows, run } = wholeOrgClone([
      { Id: tid('003', 3), AccountId: A1.t, ...stamps(RUN_USER, DURING) },
    ]);

    const verification = await new RunVerifier({ target: org(rows), source }).verify(run, NO_WAIT);

    expect(objectOf(verification, 'Contact')).toMatchObject({
      present: 1,
      withTheirRecord: 1,
      moreInTheWindow: 1,
    });
    expect(verification.verdict).toBe('partial');
  });

  it('hides no contact written twice behind the one the platform wrote with a person account of the part before it', async () => {
    const { source, rows, run } = wholeOrgClone([
      { Id: tid('003', 3), AccountId: A1.t, ...stamps(RUN_USER, DURING) },
    ]);
    rows.Contact.set(PC2.t, { ...rows.Contact.get(PC2.t), ...stamps(RUN_USER, BEFORE) });

    const verification = await new RunVerifier({ target: org(rows), source }).verify(
      { ...run, takenUp: true },
      NO_WAIT,
    );

    // It is there, and said; the window holds the other alone.
    expect(objectOf(verification, 'Contact')).toMatchObject({
      withTheirRecord: 1,
      moreInTheWindow: 1,
    });
    expect(verification.verdict).toBe('partial');
  });

  it('counts the window by the user the run says it wrote as, not by who created its first record, which a run that wrote over records did not create', async () => {
    const { source, rows, run } = wholeOrgClone([
      { Id: tid('003', 3), AccountId: A1.t, ...stamps(RUN_USER, DURING) },
    ]);
    // The task read first was created by someone else long before: written
    // over by the run, as a Sync's update writes over a record.
    rows.Task.set(T1.t, { ...rows.Task.get(T1.t), ...stamps(OTHER_USER, BEFORE) });

    const verification = await new RunVerifier({ target: org(rows), source }).verify(
      { ...run, runUserId: RUN_USER },
      NO_WAIT,
    );

    // The contact its user created in its window past the run's is counted.
    expect(objectOf(verification, 'Contact').moreInTheWindow).toBe(1);
  });

  it('counts none of the records the platform wrote with the run’s that are gone since, as the target counts none of them', async () => {
    const { source, rows, run } = wholeOrgClone();

    // The person account in the recycle bin, and its contact with it.
    const verification = await new RunVerifier({
      target: org(rows, new Set([A2.t, PC2.t])),
      source,
    }).verify(run, NO_WAIT);

    expect(objectOf(verification, 'Account')).toMatchObject({ present: 1, deleted: 1 });
    const contact = objectOf(verification, 'Contact');
    expect(contact.withTheirRecord).toBeUndefined();
    expect(contact.moreInTheWindow).toBeUndefined();
    expect(verification.verdict).toBe('partial');
  });

  it('names the lookups a clone of the whole org leaves empty on every record, and none for any other run', () => {
    expect(lookupsLeftEmptyByTheRun(true)).toEqual({ Opportunity: ['SyncedQuoteId'] });
    expect(lookupsLeftEmptyByTheRun(false)).toEqual({});
  });
});

/*
 * A clone of 150 contacts with their cases, their tasks and the cases' feed
 * items, verified on a scratch org: every record was there, and the
 * verification said `partial` — "75 more FeedItem record(s) were created …
 * during the run by the run's user than the run wrote". The target posted a
 * record's creation under each case and each task of a case as the run wrote
 * them, 225 in the run's window; the 150 feed items the run copied kept their
 * source's dates, out of it, and were subtracted from it all the same.
 */
describe('RunVerifier — what the platform posted of the records the run created', () => {
  const RUN_START = '2026-10-01T09:50:00.000Z';
  const DURING = '2026-10-01T09:55:00.000+0000';
  /** When the source's records were created: a feed item the run copies keeps it. */
  const SOURCE_DATE = '2026-08-12T14:00:00.000+0000';
  const stamps = (by: string, at: string) => ({
    CreatedById: by,
    CreatedDate: at,
    LastModifiedDate: BEFORE_END,
    LastModifiedById: by,
    SystemModstamp: BEFORE_END,
  });
  const AUDIT = [
    { name: 'Id', type: 'id' },
    { name: 'CreatedById', type: 'reference', referenceTo: ['User'] },
    { name: 'CreatedDate', type: 'datetime' },
  ];
  const ref = (name: string, referenceTo: string[]) => ({
    name,
    type: 'reference',
    createable: true,
    updateable: true,
    referenceTo,
  });
  const FIELDS = {
    Case: [...AUDIT, { name: 'Subject', type: 'string', createable: true, updateable: true }],
    Task: [...AUDIT, ref('WhatId', ['Case'])],
    FeedItem: [...AUDIT, ref('ParentId', ['Case']), { name: 'Type', type: 'picklist' }],
  };
  type Name = keyof typeof FIELDS;
  type Table = Map<string, Record<string, unknown>>;
  const table = (...rows: Array<Record<string, unknown>>): Table =>
    new Map(rows.map((row) => [String(row.Id), row]));

  const CASES = [1, 2].map((n) => ({ s: sid('500', n), t: tid('500', n) }));
  const TASK = { s: sid('00T', 1), t: tid('00T', 1) };
  /** The cases' feed items of the source, which the run copies. */
  const FEEDS = [1, 2].map((n) => ({ s: sid('0D5', n), t: tid('0D5', n) }));

  /**
   * An org of `rows`, which also counts the records a user created between
   * two dates, those of a type alone when a count names one.
   */
  function org(rows: Record<Name, Table>) {
    const faked = fakeOrg(
      Object.fromEntries(
        (Object.keys(FIELDS) as Name[]).map((name) => [
          name,
          { fields: FIELDS[name], rows: rows[name] },
        ]),
      ),
    );
    const counting = (answered: VerifiedOrg['query']) =>
      vi.fn(async (statement: string) => {
        const soql = statement.replace(LIVE_ALONE, '');
        const count =
          /^SELECT COUNT\(\) FROM (\w+) WHERE CreatedById = '(\w+)' AND CreatedDate >= (\S+) AND CreatedDate <= (\S+)(?: AND (\w+) = '(\w+)')?$/.exec(
            soql,
          );
        if (!count) return answered(statement);
        const [, object, user, from, to, field, value] = count;
        const created = [...(rows[object as Name]?.values() ?? [])].filter(
          (row) =>
            row.CreatedById === user &&
            Date.parse(String(row.CreatedDate)) >= Date.parse(from) &&
            Date.parse(String(row.CreatedDate)) <= Date.parse(to) &&
            (field === undefined || row[field] === value),
        );
        return { totalSize: created.length, records: [] };
      });
    faked.query = counting(faked.query);
    faked.queryAll = counting(faked.queryAll);
    return faked;
  }

  /**
   * The source, and the target as the run left it: two cases and a task
   * under the first, written as the run's user during the run; the cases'
   * feed items, copied with `copiedAt`; and the creations the target posted
   * of each case and of the task, as the run's user, as it wrote them.
   */
  function cloneOfCases(copiedAt = SOURCE_DATE, more: Array<Record<string, unknown>> = []) {
    const run = stamps(RUN_USER, DURING);
    const source = org({
      Case: table(...CASES.map(({ s }) => ({ Id: s, Subject: 'Help' }))),
      Task: table({ Id: TASK.s, WhatId: CASES[0].s }),
      FeedItem: table(
        ...FEEDS.map(({ s }, n) => ({ Id: s, ParentId: CASES[n].s, Type: 'CreateRecordEvent' })),
      ),
    });
    const posts = [
      ...CASES.map(({ t }, n) => ({
        Id: tid('0D5', 100 + n),
        ParentId: t,
        Type: 'CreateRecordEvent',
        ...run,
      })),
      { Id: tid('0D5', 110), ParentId: CASES[0].t, Type: 'CreateRecordEvent', ...run },
    ];
    const rows: Record<Name, Table> = {
      Case: table(...CASES.map(({ t }) => ({ Id: t, Subject: 'Help', ...run }))),
      Task: table({ Id: TASK.t, WhatId: CASES[0].t, ...run }),
      FeedItem: table(
        ...FEEDS.map(({ t }, n) => ({
          Id: t,
          ParentId: CASES[n].t,
          Type: 'CreateRecordEvent',
          ...stamps(RUN_USER, copiedAt),
        })),
        ...posts,
        ...more,
      ),
    };
    const toVerify: RunToVerify = {
      records: [
        { objectApiName: 'FeedItem', ids: FEEDS.map(({ t }) => t) },
        { objectApiName: 'Task', ids: [TASK.t] },
        { objectApiName: 'Case', ids: CASES.map(({ t }) => t) },
      ],
      remapTable: Object.fromEntries([...CASES, TASK, ...FEEDS].map(({ s, t }) => [s, t])),
      runStartedAt: new Date(RUN_START),
      runEndedAt: new Date(RUN_END),
    };
    return { source, rows, run: toVerify };
  }

  it('is verified, and says the records’ creations the target posted as written by the platform with their record', async () => {
    const { source, rows, run } = cloneOfCases();

    const verification = await new RunVerifier({ target: org(rows), source }).verify(run, NO_WAIT);

    expect(verification.verdict).toBe('verified');
    const feed = objectOf(verification, 'FeedItem');
    expect(feed).toMatchObject({ expected: 2, present: 2, withTheirRecord: 3 });
    expect(feed.moreInTheWindow).toBeUndefined();
  });

  it('counts the feed items the run wrote in its window once, whether the target dated them in it or not', async () => {
    // Where the target lets no one set a feed item's date, the run's copies
    // are dated in its window, of the same type as the platform's posts.
    const { source, rows, run } = cloneOfCases(DURING);

    const verification = await new RunVerifier({ target: org(rows), source }).verify(run, NO_WAIT);

    expect(verification.verdict).toBe('verified');
    expect(objectOf(verification, 'FeedItem')).toMatchObject({ present: 2, withTheirRecord: 3 });
    expect(objectOf(verification, 'FeedItem').moreInTheWindow).toBeUndefined();
  });

  it('still counts a feed item of another type the run’s user posted in the run’s window', async () => {
    const { source, rows, run } = cloneOfCases(SOURCE_DATE, [
      { Id: tid('0D5', 120), ParentId: CASES[1].t, Type: 'TextPost', ...stamps(RUN_USER, DURING) },
    ]);

    const verification = await new RunVerifier({ target: org(rows), source }).verify(run, NO_WAIT);

    expect(objectOf(verification, 'FeedItem')).toMatchObject({
      present: 2,
      withTheirRecord: 3,
      moreInTheWindow: 1,
    });
    expect(verification.verdict).toBe('partial');
  });
});

/**
 * A clone of a case, its two contacts and their two emails, every record
 * right: Salesforce wrote a task for each person an email is tied to, named
 * the second of one of them, and posted each email to the feed of its case.
 * Run on a real org, its verification ended partial for both.
 */
describe('RunVerifier — emails of a case, whose tasks and posts the platform writes', () => {
  const DURING = '2026-10-01T09:55:00.000+0000';
  const stamps = (by = RUN_USER, at = DURING) => ({
    CreatedById: by,
    CreatedDate: at,
    LastModifiedDate: at,
    LastModifiedById: by,
    SystemModstamp: at,
  });
  const both = (prefix: string, n: number) => ({ s: sid(prefix, n), t: tid(prefix, n) });
  const CASE = both('500', 1);
  const [KIM, LEE] = [both('003', 1), both('003', 2)];
  const EMAILS = [both('02s', 1), both('02s', 2)];
  /** Per email, the task of each contact. */
  const TASKS = EMAILS.map((_email, n) => [both('00T', 2 * n + 1), both('00T', 2 * n + 2)]);
  const SOURCE_POST = both('0D5', 1);
  const LOOKUPS = {
    Case: [],
    Contact: [],
    EmailMessage: [lookup('ParentId', 'Case'), lookup('ActivityId', 'Task')],
    Task: [lookup('WhoId', 'Contact', 'Lead'), lookup('WhatId', 'Case')],
    FeedItem: [lookup('ParentId', 'Case')],
  };

  /** @param change - Takes the tables of the target before they are read. */
  function clone(
    change: (target: Record<string, Array<Record<string, unknown>>>) => void = () => {},
  ) {
    const rows = (side: 's' | 't', named: (email: number) => number) => ({
      Case: [{ Id: CASE[side], ...stamps() }],
      Contact: [KIM, LEE].map((who) => ({ Id: who[side], ...stamps() })),
      EmailMessage: EMAILS.map((email, n) => ({
        Id: email[side],
        ParentId: CASE[side],
        ActivityId: TASKS[n][named(n)][side],
        ...stamps(),
      })),
      EmailMessageRelation: EMAILS.flatMap((email, n) =>
        [KIM, LEE].map((who, m) => ({
          Id: both('0CZ', 2 * n + m)[side],
          EmailMessageId: email[side],
          RelationId: who[side],
          ...stamps(),
        })),
      ),
      Task: TASKS.flatMap((tasks, n) =>
        tasks.map((task, m) => ({
          Id: task[side],
          WhoId: [KIM, LEE][m][side],
          WhatId: CASE[side],
          Subject: `Email: message ${n}`,
          TaskSubtype: 'Email',
          ...stamps(),
        })),
      ),
      FeedItem: [
        {
          Id: SOURCE_POST[side],
          ParentId: CASE[side],
          Type: 'TextPost',
          ...stamps(RUN_USER, '2026-08-12T14:00:00.000+0000'),
        },
      ],
    });
    const target: Record<string, Array<Record<string, unknown>>> = rows('t', (email) =>
      // Salesforce names the second contact's task of the first email.
      email === 0 ? 1 : 0,
    );
    target['FeedItem'].push(
      ...['CreateRecordEvent', 'EmailMessageEvent', 'EmailMessageEvent'].map((Type, n) => ({
        Id: tid('0D5', 10 + n),
        ParentId: CASE.t,
        Type,
        ...stamps(),
      })),
    );
    change(target);
    const all = [CASE, KIM, LEE, ...EMAILS, ...TASKS.flat(), SOURCE_POST];
    const run: RunToVerify = {
      records: [
        { objectApiName: 'FeedItem', ids: [SOURCE_POST.t] },
        // The tasks Salesforce wrote, which the run took for its source's.
        { objectApiName: 'Task', ids: TASKS.flat().map(({ t }) => t) },
        { objectApiName: 'EmailMessage', ids: EMAILS.map(({ t }) => t) },
        { objectApiName: 'Contact', ids: [KIM.t, LEE.t] },
        { objectApiName: 'Case', ids: [CASE.t] },
      ],
      remapTable: Object.fromEntries(all.map(({ s, t }) => [s, t])),
      runStartedAt: new Date('2026-10-01T09:50:00.000Z'),
      runEndedAt: new Date(RUN_END),
    };
    return {
      run,
      verifier: new RunVerifier({
        source: readBackOrg({ tables: rows('s', () => 0), lookups: LOOKUPS }),
        target: {
          ...readBackOrg({ tables: target, lookups: LOOKUPS }),
          describeGlobal: async () => ({ sobjects: [{ name: 'FeedItem', keyPrefix: '0D5' }] }),
        },
      }),
    };
  }

  it('is verified, whichever task of an email the platform names, with a post of each email', async () => {
    const { verifier, run } = clone();

    const verification = await verifier.verify(run, NO_WAIT);

    expect(objectOf(verification, 'EmailMessage')).toMatchObject({
      linksChecked: 4,
      linksBroken: 0,
      brokenLinks: [],
    });
    expect(objectOf(verification, 'EmailMessage').explainedLinks).toBeUndefined();
    const feed = objectOf(verification, 'FeedItem');
    expect(feed).toMatchObject({ present: 1, withTheirRecord: 3 });
    expect(feed.moreInTheWindow).toBeUndefined();
    expect(verification.verdict).toBe('verified');
  });

  it('still says a lookup broke of an email at the task of another', async () => {
    const { verifier, run } = clone((target) => {
      target['EmailMessage'][0]['ActivityId'] = TASKS[1][0].t;
    });

    const verification = await verifier.verify(run, NO_WAIT);

    expect(objectOf(verification, 'EmailMessage').brokenLinks).toEqual([
      {
        recordId: EMAILS[0].t,
        field: 'ActivityId',
        expected: TASKS[0][0].t,
        found: TASKS[1][0].t,
      },
    ]);
    expect(verification.verdict).toBe('partial');
  });

  it('still counts a post past one an email, and what a person posted, each by its type', async () => {
    const { verifier, run } = clone((target) => {
      target['FeedItem'].push(
        ...['EmailMessageEvent', 'CallLogPost'].map((Type, n) => ({
          Id: tid('0D5', 20 + n),
          ParentId: CASE.t,
          Type,
          ...stamps(),
        })),
      );
    });

    const verification = await verifier.verify(run, NO_WAIT);

    expect(objectOf(verification, 'FeedItem')).toMatchObject({
      withTheirRecord: 3,
      moreInTheWindow: 2,
      moreInTheWindowByType: { EmailMessageEvent: 1, CallLogPost: 1 },
    });
    expect(verification.verdict).toBe('partial');
  });

  describe('of a run that links the source’s posts to those the platform wrote', () => {
    /** The clone, its source's posts linked, beside the one it sent or with none sent. */
    function linked(
      sent: boolean,
      change?: (target: Record<string, Array<Record<string, unknown>>>) => void,
    ) {
      const posts = [0, 1, 2].map((n) => ({ s: sid('0D5', 10 + n), t: tid('0D5', 10 + n) }));
      const { run, verifier } = clone(change);
      return {
        verifier,
        run: {
          ...run,
          records: run.records.filter(({ objectApiName }) => sent || objectApiName !== 'FeedItem'),
          remapTable: {
            ...run.remapTable,
            ...Object.fromEntries(posts.map(({ s, t }) => [s, t])),
          },
          withTheirRecord: posts.map(({ s }) => s),
        },
      };
    }
    const postOf = (Type: string, n: number) => ({
      Id: tid('0D5', 20 + n),
      ParentId: CASE.t,
      Type,
      ...stamps(),
    });

    it('counts each once, and still says what a person posted', async () => {
      const { verifier, run } = linked(true);
      const verification = await verifier.verify(run, NO_WAIT);
      expect(objectOf(verification, 'FeedItem')).toMatchObject({ present: 1, withTheirRecord: 3 });
      expect(verification.verdict).toBe('verified');

      // Counted once as linked and once as posted, the creation of the case hid it.
      const beside = linked(true, (target) => target['FeedItem'].push(postOf('CallLogPost', 0)));
      const more = await beside.verifier.verify(beside.run, NO_WAIT);
      expect(objectOf(more, 'FeedItem')).toMatchObject({
        withTheirRecord: 3,
        moreInTheWindow: 1,
        moreInTheWindowByType: { CallLogPost: 1 },
      });
    });

    it('is verified when it sent none, with the creation the platform posted of another of its records', async () => {
      const { verifier, run } = linked(false, (target) => {
        target['FeedItem'] = target['FeedItem'].filter(({ Id }) => Id !== SOURCE_POST.t);
        target['FeedItem'].push(postOf('CreateRecordEvent', 0));
      });

      const verification = await verifier.verify(run, NO_WAIT);

      const feed = objectOf(verification, 'FeedItem');
      expect(feed).toMatchObject({ expected: 0, withTheirRecord: 4 });
      expect(feed.moreInTheWindow).toBeUndefined();
      expect(verification.verdict).toBe('verified');
    });
  });
});

/**
 * A seed: two accounts and three contacts it created, with no source to read,
 * each contact's AccountId declared as pointing at the run's accounts.
 */
function seedRun(contacts: Record<string, Record<string, unknown>> = {}) {
  const contactRow = (n: number) =>
    targetRow(tid('003', n), { AccountId: tid('001', ((n - 1) % 2) + 1), CreatedById: RUN_USER });
  const target = fakeOrg({
    Account: {
      fields: [...ACCOUNT_FIELDS, { name: 'CreatedById', type: 'reference' }],
      rows: new Map([
        [tid('001', 1), targetRow(tid('001', 1))],
        [tid('001', 2), targetRow(tid('001', 2))],
        // An account the org held before the run.
        [tid('001', 8), targetRow(tid('001', 8), { CreatedDate: '2026-09-01T08:00:00.000+0000' })],
        // One another user created as the run wrote.
        [
          tid('001', 9),
          targetRow(tid('001', 9), {
            CreatedDate: '2026-10-01T09:59:59.000+0000',
            CreatedById: OTHER_USER,
          }),
        ],
      ]),
    },
    Contact: {
      fields: [
        ...CONTACT_FIELDS.map((f) =>
          f.name === 'AccountId' ? { ...f, referenceTo: ['Account'] } : f,
        ),
        { name: 'CreatedById', type: 'reference' },
      ],
      rows: new Map(
        [1, 2, 3].map((n) => [
          tid('003', n),
          { ...contactRow(n), ...(contacts[tid('003', n)] ?? {}) },
        ]),
      ),
    },
  });
  const run: RunToVerify = {
    records: [
      { objectApiName: 'Account', ids: [tid('001', 1), tid('001', 2)] },
      { objectApiName: 'Contact', ids: [tid('003', 1), tid('003', 2), tid('003', 3)] },
    ],
    remapTable: {},
    runEndedAt: new Date(RUN_END),
    runStartedAt: new Date('2026-10-01T09:59:00.000Z'),
    linksByMembership: [
      {
        objectApiName: 'Contact',
        field: 'AccountId',
        parentObject: 'Account',
        parents: 'run',
        among: [tid('001', 1), tid('001', 2)],
      },
    ],
  };
  return { target, run };
}

describe('RunVerifier, lookups checked by what they point at', () => {
  const NO_SOURCE = { unavailable: 'A seed reads no source.' };

  it('verifies a seed whose every contact points at an account the run created, with no source to read', async () => {
    const { target, run } = seedRun();

    const verification = await new RunVerifier({ target, source: NO_SOURCE }).verify(run, NO_WAIT);

    expect(verification.verdict).toBe('verified');
    expect(verification.linksUnchecked).toBeUndefined();
    expect(objectOf(verification, 'Contact')).toMatchObject({ linksChecked: 3, linksBroken: 0 });
    // The accounts have no lookup the run declared.
    expect(objectOf(verification, 'Account').linksChecked).toBe(0);
  });

  it('names a lookup emptied or pointed at another record since, and lowers the verdict', async () => {
    const { target, run } = seedRun({
      [tid('003', 2)]: { AccountId: null },
      [tid('003', 3)]: { AccountId: tid('001', 9) },
    });

    const verification = await new RunVerifier({ target, source: NO_SOURCE }).verify(run, NO_WAIT);

    expect(verification.verdict).toBe('partial');
    const contacts = objectOf(verification, 'Contact');
    expect(contacts).toMatchObject({ linksChecked: 3, linksBroken: 2 });
    expect(contacts.brokenLinks).toEqual([
      {
        recordId: tid('003', 2),
        field: 'AccountId',
        expected: 'Account',
        found: null,
        parents: 'run',
      },
      {
        recordId: tid('003', 3),
        field: 'AccountId',
        expected: 'Account',
        found: tid('001', 9),
        parents: 'run',
      },
    ]);
  });

  it('holds a lookup drawn from the org’s own records to one the org held before the run, and to no other', async () => {
    const { target, run } = seedRun({
      [tid('003', 1)]: { AccountId: tid('001', 8) },
      [tid('003', 2)]: { AccountId: tid('001', 9) },
    });
    const drawn: RunToVerify = {
      ...run,
      linksByMembership: [
        {
          objectApiName: 'Contact',
          field: 'AccountId',
          parentObject: 'Account',
          parents: 'org',
          among: [],
          heldBefore: true,
        },
      ],
    };

    const verification = await new RunVerifier({ target, source: NO_SOURCE }).verify(
      drawn,
      NO_WAIT,
    );

    const contacts = objectOf(verification, 'Contact');
    // The third contact points at the run's own account, which the org did
    // not hold before the run: named, as the one another user created.
    expect(contacts).toMatchObject({ linksChecked: 3, linksBroken: 2 });
    expect(contacts.brokenLinks.map((link) => link.found)).toEqual([tid('001', 9), tid('001', 1)]);
  });

  it('counts no empty lookup where the run had nothing to point at, or read the lookups from the describe', async () => {
    const { target, run } = seedRun({ [tid('003', 2)]: { AccountId: null } });
    const described: RunToVerify = {
      ...run,
      linksByMembership: [
        { ...run.linksByMembership![0], parents: 'run-or-org', emptyHolds: true },
      ],
    };

    const verification = await new RunVerifier({ target, source: NO_SOURCE }).verify(
      described,
      NO_WAIT,
    );

    expect(verification.verdict).toBe('verified');
    expect(objectOf(verification, 'Contact')).toMatchObject({ linksChecked: 2, linksBroken: 0 });
  });

  it('leaves the lookups unchecked, and the verdict partial, of a field the target does not show', async () => {
    const { target, run } = seedRun();
    const hidden: RunToVerify = {
      ...run,
      linksByMembership: [{ ...run.linksByMembership![0], field: 'Hidden__c' }],
    };

    const verification = await new RunVerifier({ target, source: NO_SOURCE }).verify(
      hidden,
      NO_WAIT,
    );

    expect(verification.verdict).toBe('partial');
    expect(objectOf(verification, 'Contact').linksUnchecked).toContain('Hidden__c');
  });

  it('still leaves a run with no source and no lookup declared unchecked and partial', async () => {
    const { target, run } = seedRun();
    const undeclared: RunToVerify = { ...run };
    delete undeclared.linksByMembership;

    const verification = await new RunVerifier({ target, source: NO_SOURCE }).verify(
      undeclared,
      NO_WAIT,
    );

    expect(verification.verdict).toBe('partial');
    expect(verification.linksUnchecked).toBe('A seed reads no source.');
  });
});

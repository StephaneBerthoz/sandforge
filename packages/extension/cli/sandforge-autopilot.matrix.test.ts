import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./sfSession.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./sfSession.js')>();
  return { ...actual, loadOrg: vi.fn(actual.loadOrg), makeConn: vi.fn(actual.makeConn) };
});
// What the target runs, as the reader Forge's clone command reads it with
// would answer it: nothing, here.
const readAutomation = vi.hoisted(() => vi.fn());
vi.mock('./sandforge-clone.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./sandforge-clone.js')>()),
  targetAutomationReader: () => ({ read: readAutomation }),
}));

import type { ForgeTargetAutomation } from '@sandforge/shared';
import { loadOrg, makeConn } from './sfSession.js';
import { main } from './sandforge-autopilot';
import { countingConnection, describeOf, largeOrg, type LargeOrgField } from '../src/test/largeOrg';
import { RECORD_TYPES_SOQL } from '../src/modules/sync/RecordTypeMapper.js';

/*
 * The matrix of a real gate, between a source of developer orgs and a target
 * whose admin may not use one record type of the opportunity: the first five
 * accounts and the first five opportunities by Id, three of those on a type
 * the admin may use and two on the one they may not, every one of an account
 * past the first five. The plan said "5 record(s) on Master in the source"
 * and nothing of the two the run then held back; the run wrote three
 * opportunities without their account and said nothing of it.
 */

/** A fake id: the object's prefix, then a counter. */
const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const SOURCE_RETAIL = id('012', 1);
const SOURCE_HIDDEN = id('012', 2);
const TARGET_RETAIL = id('012', 101);
const TARGET_HIDDEN = id('012', 102);
const MASTER = '012000000000000AAA';

/** The field an opportunity holds its record type in. */
const RECORD_TYPE_FIELD: LargeOrgField = {
  name: 'RecordTypeId',
  label: 'Record Type',
  type: 'reference',
  referenceTo: ['RecordType'],
  relationshipName: 'RecordType',
  nillable: true,
  createable: true,
  updateable: true,
  unique: false,
  externalId: false,
  cascadeDelete: false,
  defaultValue: null,
};

/** The target's Opportunity for its admin: SFX_Hidden kept from them, SFX_Retail open, Master the default. */
const OPPORTUNITY_TYPES = [
  {
    recordTypeId: TARGET_HIDDEN,
    developerName: 'SFX_Hidden',
    name: 'SFX Hidden',
    available: false,
    active: true,
    master: false,
    defaultRecordTypeMapping: false,
  },
  {
    recordTypeId: TARGET_RETAIL,
    developerName: 'SFX_Retail',
    name: 'SFX Retail',
    available: true,
    active: true,
    master: false,
    defaultRecordTypeMapping: false,
  },
  {
    recordTypeId: MASTER,
    developerName: 'Master',
    name: 'Master',
    available: true,
    active: true,
    master: true,
    defaultRecordTypeMapping: true,
  },
];

/** Each org's record types by name, as `RECORD_TYPES_SOQL` reads them. */
const recordTypeRows = (retail: string, hidden: string) => [
  { Id: retail, Name: 'SFX Retail', DeveloperName: 'SFX_Retail', SobjectType: 'Opportunity' },
  { Id: hidden, Name: 'SFX Hidden', DeveloperName: 'SFX_Hidden', SobjectType: 'Opportunity' },
];

/** Eight accounts by Id; a run cut to five copies the first five. */
const ACCOUNTS = Array.from({ length: 8 }, (_, i) => ({
  Id: id('001', i + 1),
  Name: `Account ${i + 1}`,
  OperatingHoursId: null,
}));

/**
 * Ten opportunities by Id: the first five, which a run cut to five copies,
 * three on SFX_Retail and two on SFX_Hidden, each of an account past the
 * first five; the five after them on Master.
 */
const OPPORTUNITIES = [
  ...[SOURCE_RETAIL, SOURCE_HIDDEN, SOURCE_RETAIL, SOURCE_HIDDEN, SOURCE_RETAIL].map(
    (recordTypeId, i) => ({
      Id: id('006', i + 1),
      Name: `Opportunity ${i + 1}`,
      StageName: 'Prospecting',
      AccountId: id('001', 6 + (i % 3)),
      RecordTypeId: recordTypeId,
    }),
  ),
  ...Array.from({ length: 5 }, (_, i) => ({
    Id: id('006', i + 6),
    Name: `Opportunity ${i + 6}`,
    StageName: 'Prospecting',
    AccountId: id('001', i + 1),
    RecordTypeId: null,
  })),
];

const TABLES: Record<string, Array<Record<string, unknown>>> = {
  Account: ACCOUNTS,
  Opportunity: OPPORTUNITIES,
};

/** The fields a `FIELDS(ALL)` read of each object answers. */
const ALL_FIELDS: Record<string, string[]> = {
  Account: ['Id', 'Name', 'OperatingHoursId'],
  Opportunity: ['Id', 'Name', 'StageName', 'AccountId', 'RecordTypeId'],
};

const NOTHING_RUNS: ForgeTargetAutomation = {
  objectsRead: ['Account', 'Opportunity'],
  objects: [],
  unread: [],
  conditionsNotRead: 0,
  conditionsBound: 25,
  requests: 4,
};

/** The command line, after the script's own two words. */
const argv = (...rest: string[]) => [
  'node',
  'sandforge-autopilot.ts',
  '--source',
  'SRC',
  '--target',
  'TGT',
  '--object',
  'Account',
  '--object',
  'Opportunity',
  '--max-records-per-object',
  '5',
  ...rest,
];

/** The rows a read in the order of the ids selects: after an id, and up to a limit, of the fields named. */
function readInIdOrder(soql: string): { records: Array<Record<string, unknown>> } | undefined {
  const read =
    /^SELECT (.+?) FROM (\w+)(?: WHERE Id > '(\w+)')? ORDER BY Id(?: LIMIT (\d+))?$/.exec(soql);
  if (!read) return undefined;
  const [, select, object, after, limit] = read;
  const table = TABLES[object];
  if (!table) return undefined;
  const fields = select === 'FIELDS(ALL)' ? ALL_FIELDS[object] : select.split(', ');
  const rows = table
    .filter((row) => after === undefined || String(row['Id']) > after)
    .slice(0, limit === undefined ? undefined : Number(limit));
  return {
    records: rows.map((row) => Object.fromEntries(fields.map((field) => [field, row[field]]))),
  };
}

/** A count per record type, of a table or of the ids it names. */
function recordTypeCount(soql: string): { records: Array<Record<string, unknown>> } | undefined {
  const count =
    /^SELECT RecordTypeId, COUNT\(Id\) n FROM (\w+)(?: WHERE Id IN \((.*)\))? GROUP BY RecordTypeId$/.exec(
      soql,
    );
  if (!count) return undefined;
  const asked = count[2] ? new Set([...count[2].matchAll(/'([^']+)'/g)].map(([, v]) => v)) : null;
  const counted = new Map<unknown, number>();
  for (const row of TABLES[count[1]] ?? []) {
    if (asked && !asked.has(String(row['Id']))) continue;
    const type = row['RecordTypeId'] ?? null;
    counted.set(type, (counted.get(type) ?? 0) + 1);
  }
  return { records: [...counted].map(([RecordTypeId, n]) => ({ RecordTypeId, n })) };
}

/**
 * The source above, and a target that refuses what the org refuses: a record
 * on a record type its admin may not use, and a lookup at a record it does
 * not hold, in the org's words. Every write the target took is in `held`.
 * `accountRequired`: both orgs require the account of an opportunity.
 */
function orgs(options: { accountRequired?: boolean } = {}) {
  const org = largeOrg({ customObjects: 0, cases: 0, leads: 0 });
  org.objects.get('Opportunity')?.fields.push(RECORD_TYPE_FIELD);
  const accountId = org.objects.get('Opportunity')?.fields.find((f) => f.name === 'AccountId');
  if (accountId && options.accountRequired) accountId.nillable = false;
  org.rows.Account = ACCOUNTS;
  org.rows.Opportunity = OPPORTUNITIES as never;
  const source = countingConnection(org);
  const target = countingConnection(org);
  const sourceQueries: string[] = [];
  const answered = (records: Array<Record<string, unknown>>) => ({
    records,
    totalSize: records.length,
    done: true as const,
  });
  const sourceConn = {
    ...source.conn,
    query: async (soql: string) => {
      sourceQueries.push(soql);
      if (soql.startsWith(RECORD_TYPES_SOQL)) {
        return answered(recordTypeRows(SOURCE_RETAIL, SOURCE_HIDDEN));
      }
      const ordered = readInIdOrder(soql) ?? recordTypeCount(soql);
      return ordered ? answered(ordered.records) : source.conn.query(soql);
    },
  };
  /** What the target holds of the run's writes, by id: each record as it went in. */
  const held = new Map<string, Record<string, unknown>>();
  let next = 0;
  const refusal = (statusCode: string, message: string, fields: string[]) => ({
    success: false,
    errors: [{ statusCode, message, fields }],
  });
  /** What the org says of a write naming a record type its user may not use, or a record it lacks. */
  const refusedFor = (record: Record<string, unknown>) => {
    const type = record['RecordTypeId'];
    if (typeof type === 'string' && type !== TARGET_RETAIL) {
      return refusal(
        'INVALID_CROSS_REFERENCE_KEY',
        `Record Type ID: this ID value isn't valid for the user: ${type}`,
        ['RecordTypeId'],
      );
    }
    const account = record['AccountId'];
    if (options.accountRequired && 'StageName' in record && typeof account !== 'string') {
      return refusal('REQUIRED_FIELD_MISSING', 'Required fields are missing: [AccountId]', [
        'AccountId',
      ]);
    }
    if (typeof account === 'string' && !held.has(account)) {
      return refusal(
        'INSUFFICIENT_ACCESS_ON_CROSS_REFERENCE_ENTITY',
        'insufficient access rights on cross-reference id',
        [],
      );
    }
    return undefined;
  };
  const update = vi.fn(async (records: Array<Record<string, unknown>>) =>
    records.map((record) => {
      const refused = refusedFor(record);
      if (refused) return refused;
      held.set(String(record['Id']), { ...held.get(String(record['Id'])), ...record });
      return { id: record['Id'], success: true, errors: [] };
    }),
  );
  const targetConn = {
    ...target.conn,
    query: async (soql: string) => {
      if (soql.includes('FROM Organization')) {
        return answered([{ Id: '00D000000000001AAA', IsSandbox: true }]);
      }
      if (soql.startsWith(RECORD_TYPES_SOQL)) {
        return answered(recordTypeRows(TARGET_RETAIL, TARGET_HIDDEN));
      }
      return target.conn.query(soql);
    },
    request: vi.fn(async () => ({
      DataStorageMB: { Max: 200, Remaining: 150 },
      DailyApiRequests: { Max: 15_000, Remaining: 14_000 },
    })),
    sobject: (name: string) => ({
      describe: async () => ({
        ...describeOf(org, name),
        recordTypeInfos: name === 'Opportunity' ? OPPORTUNITY_TYPES : [],
      }),
      create: vi.fn(async (records: Array<Record<string, unknown>>) =>
        records.map((record) => {
          const refused = refusedFor(record);
          if (refused) return refused;
          const newId = `${name === 'Account' ? '001' : '006'}T${String(++next).padStart(11, '0')}AAA`;
          held.set(newId, { ...record, Id: newId });
          return { id: newId, success: true, errors: [] };
        }),
      ),
      update,
    }),
  };
  vi.mocked(loadOrg).mockImplementation(async (alias) => ({
    alias,
    username: `${alias}@example.invalid`,
    accessToken: 'token',
    instanceUrl: 'https://example.invalid',
  }));
  vi.mocked(makeConn).mockImplementation(
    (session) => (session.alias === 'SRC' ? sourceConn : targetConn) as never,
  );
  return { held, update, sourceQueries };
}

describe('sandforge-autopilot — the matrix of five accounts and five opportunities', () => {
  let out: string[];
  let err: string[];

  beforeEach(() => {
    out = [];
    err = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      out.push(String(chunk));
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      err.push(String(chunk));
      return true;
    });
    readAutomation.mockReset();
    readAutomation.mockResolvedValue(NOTHING_RUNS);
  });

  afterEach(() => {
    process.exitCode = undefined;
    vi.restoreAllMocks();
  });

  describe('the dry run', () => {
    /** What a closed record type holds back of the five opportunities, as the run says it. */
    const HIDDEN_HELD = {
      statusCode: 'RECORD_TYPE_UNAVAILABLE',
      fields: ['RecordTypeId'],
      count: 2,
      message:
        '2 Opportunity records use record type SFX_Hidden (SFX Hidden), which the running user ' +
        'cannot use in the target org. Give the running user access to record type SFX_Hidden ' +
        'on Opportunity.',
    };

    it('announces the two opportunities a closed record type holds back, in --json and on its line', async () => {
      orgs();

      await main(argv('--dry-run', '--json'));

      const printed = JSON.parse(out.join('')) as { recordTypesHeldBack?: unknown };
      expect(printed.recordTypesHeldBack).toEqual({ Opportunity: [HIDDEN_HELD] });
      expect(err.join('')).toContain(
        'records on a record type closed to the user the run writes as, held back before their ' +
          'write with the records under them (1 object(s)):\n' +
          `  Opportunity  RECORD_TYPE_UNAVAILABLE [RecordTypeId] x2: ${HIDDEN_HELD.message}\n`,
      );
    });

    it('no longer says the five opportunities it copies go in on Master: none of them is', async () => {
      orgs();

      await main(argv('--dry-run', '--json'));

      const printed = JSON.parse(out.join('')) as {
        graph: { nodes: Array<{ objectApiName: string; recordTypeGiven?: unknown }> };
      };
      const node = printed.graph.nodes.find((n) => n.objectApiName === 'Opportunity');
      expect(node).not.toHaveProperty('recordTypeGiven');
      expect(err.join('')).not.toContain('on Master in the source');
    });

    it('reads the record types of the five it copies once, by Id, and writes nothing', async () => {
      const { held, sourceQueries } = orgs();

      await main(argv('--dry-run'));

      expect(
        sourceQueries.filter((soql) => soql.startsWith('SELECT Id, RecordTypeId FROM')),
      ).toEqual(['SELECT Id, RecordTypeId FROM Opportunity ORDER BY Id LIMIT 5']);
      expect(held.size).toBe(0);
    });

    it('counts its read of the record types among the requests of the source it read to make the plan', async () => {
      const { sourceQueries } = orgs();

      await main(argv('--dry-run', '--json'));

      const printed = JSON.parse(out.join('')) as {
        writeGate: {
          sourceRequestsRead?: Record<'scan' | 'recordTypes' | 'lookups' | 'picklists', number>;
        };
      };
      // Both orgs' record types, a request of the source, then the five
      // opportunities copied, a page.
      const read = sourceQueries.filter(
        (soql) => soql.startsWith(RECORD_TYPES_SOQL) || soql.startsWith('SELECT Id, RecordTypeId'),
      );
      expect(read).toHaveLength(2);
      expect(printed.writeGate.sourceRequestsRead?.recordTypes).toBe(2);
      const scan = printed.writeGate.sourceRequestsRead?.scan ?? 0;
      // And the five accounts copied, with their parent, and the five
      // opportunities, with their account: a page each.
      const lookups = printed.writeGate.sourceRequestsRead?.lookups ?? 0;
      expect(lookups).toBe(2);
      // And the stage of the five opportunities, checked against the target's list.
      expect(printed.writeGate.sourceRequestsRead?.picklists).toBe(1);
      expect(err.join('')).toContain(
        'beside them, the scan, the read of the record types, the read of the lookups past a cut ' +
          `and the read of the picklist values read ${scan + 2 + lookups + 1} request(s) of SRC ` +
          'to make the plan',
      );
    });

    /** What the plan says of the five opportunities' accounts, past the five accounts copied. */
    const ACCOUNT_PAST_THE_CUT = {
      statusCode: 'PARENT_OUTSIDE_RUN',
      fields: ['AccountId'],
      count: 5,
      message:
        'the Account record its AccountId names is not among the first 5 Account records by Id ' +
        'the run copies: written, this record keeps its AccountId empty; copy more of them per ' +
        'object to take it in.',
    };

    it('announces the AccountId the cut of the accounts leaves empty, in --json and on its line', async () => {
      // The plan said nothing of it, and the run wrote three opportunities
      // without their account.
      orgs();

      await main(argv('--dry-run', '--json'));

      const printed = JSON.parse(out.join('')) as { lookupsOutsideRun?: unknown };
      expect(printed.lookupsOutsideRun).toEqual({ Opportunity: [ACCOUNT_PAST_THE_CUT] });
      expect(err.join('')).toContain(
        'lookups the run leaves empty, the record they name past the first records by Id it ' +
          'copies of a table cut short (1 object(s)):\n' +
          `  Opportunity  PARENT_OUTSIDE_RUN [AccountId] up to 5: ${ACCOUNT_PAST_THE_CUT.message}\n`,
      );
    });

    it('reads the five opportunities it copies with their account, and counts that read', async () => {
      const { held, sourceQueries } = orgs();

      await main(argv('--dry-run', '--json'));

      expect(sourceQueries).toContain('SELECT Id, AccountId FROM Opportunity ORDER BY Id');
      const printed = JSON.parse(out.join('')) as {
        writeGate: { sourceRequestsRead?: { lookups?: number } };
      };
      expect(printed.writeGate.sourceRequestsRead?.lookups).toBeGreaterThan(0);
      expect(err.join('')).toContain('the read of the lookups past a cut and ');
      expect(held.size).toBe(0);
    });

    it('says what the run then meets: the same lookup left empty, on those of the five it writes', async () => {
      orgs();
      await main(argv('--dry-run', '--json'));
      const plan = JSON.parse(out.join('')) as {
        lookupsOutsideRun: Record<string, Array<{ statusCode: string; fields: string[] }>>;
      };
      out.length = 0;
      orgs();

      await main(argv('--json'));

      const run = JSON.parse(out.join('')) as {
        result: {
          lookups: Record<
            string,
            { refusals: Array<{ statusCode: string; fields: string[]; count: number }> }
          >;
          objectOutcomes: Record<string, { failed: number }>;
        };
      };
      const [planned] = plan.lookupsOutsideRun['Opportunity'] ?? [];
      const [met] = run.result.lookups['Opportunity']?.refusals ?? [];
      expect({ statusCode: met?.statusCode, fields: met?.fields }).toEqual({
        statusCode: planned?.statusCode,
        fields: planned?.fields,
      });
      // Five copied, two held back for their record type: three written without it.
      expect(met?.count).toBe(5 - (run.result.objectOutcomes['Opportunity']?.failed ?? 0));
    });

    it('announces the opportunities the target refuses, their account required and past the cut', async () => {
      // The plan said nothing of them: "the run says that refusal", once the
      // others were written.
      orgs({ accountRequired: true });
      await main(argv('--dry-run', '--json'));
      const plan = JSON.parse(out.join('')) as Record<string, unknown>;
      out.length = 0;
      const message =
        'the Account record its AccountId names is not among the first 5 Account records by Id ' +
        'the run copies, and the target refuses this record without its AccountId; copy more of ' +
        'them per object to take it in.';

      expect(plan).not.toHaveProperty('lookupsOutsideRun');
      expect(plan['requiredLookupsOutsideRun']).toEqual({
        Opportunity: [
          { statusCode: 'PARENT_OUTSIDE_RUN', fields: ['AccountId'], count: 5, message },
        ],
      });
      expect(err.join('')).toContain(
        'records the target would refuse, a lookup they cannot be written without at a record ' +
          'past the first records by Id the run copies of a table cut short (1 object(s)):\n' +
          `  Opportunity  PARENT_OUTSIDE_RUN [AccountId] up to 5: ${message}\n`,
      );
      expect(err.join('')).not.toContain('lookups the run leaves empty');

      // And the run writes none of the five.
      orgs({ accountRequired: true });
      await main(argv('--json'));
      const run = JSON.parse(out.join('')) as {
        result: { objectOutcomes: Record<string, { written: number; failed: number }> };
      };
      expect(run.result.objectOutcomes['Opportunity']).toMatchObject({ written: 0, failed: 5 });
    });

    it('says what the run then meets: the same two held back, under the same words', async () => {
      orgs();
      await main(argv('--dry-run', '--json'));
      const plan = JSON.parse(out.join('')) as { recordTypesHeldBack: Record<string, unknown> };
      out.length = 0;
      orgs();

      await main(argv('--json'));

      const run = JSON.parse(out.join('')) as {
        result: { objectOutcomes: Record<string, { refusals: unknown[] }> };
      };
      expect(run.result.objectOutcomes['Opportunity']?.refusals).toEqual(
        plan.recordTypesHeldBack['Opportunity'],
      );
    });
  });

  describe('the dry run of tables copied whole', () => {
    it('counts its read of the record types of a table copied whole, a count per record type, among the requests it read', async () => {
      // Ten opportunities and eight accounts, under the bound: the record
      // types of the opportunities are counted by one GROUP BY of the table,
      // a request the line said nothing of when only the cut tables counted.
      const { sourceQueries } = orgs();

      await main(
        argv('--dry-run', '--json').map((word, at, words) =>
          words[at - 1] === '--max-records-per-object' ? '20' : word,
        ),
      );

      const counted = sourceQueries.filter((soql) => / GROUP BY RecordTypeId$/.test(soql));
      expect(counted).toEqual([
        'SELECT RecordTypeId, COUNT(Id) n FROM Opportunity GROUP BY RecordTypeId',
      ]);
      const printed = JSON.parse(out.join('')) as {
        writeGate: { sourceRequestsRead?: { scan?: number; recordTypes?: number } };
      };
      // The record types of the source, a request, and the count of the table, another.
      expect(printed.writeGate.sourceRequestsRead?.recordTypes).toBe(2);
      expect(sourceQueries.filter((soql) => soql.startsWith(RECORD_TYPES_SOQL))).toHaveLength(1);
    });
  });

  describe('a real run', () => {
    it('writes three opportunities of five and says the three AccountId it left empty, why and what to do, in --json', async () => {
      const { held } = orgs();

      await main(argv('--json'));

      const printed = JSON.parse(out.join('')) as {
        result: {
          status: string;
          objectOutcomes: Record<string, { written: number; failed: number }>;
          lookups: unknown;
        };
      };
      expect(printed.result.objectOutcomes['Opportunity']).toMatchObject({ written: 3, failed: 2 });
      expect(printed.result.status).toBe('partial');
      expect(printed.result.lookups).toEqual({
        Opportunity: {
          filled: 0,
          refusals: [
            {
              statusCode: 'PARENT_OUTSIDE_RUN',
              fields: ['AccountId'],
              count: 3,
              message:
                'the Account record its AccountId names is not among the Account records this ' +
                'run read, and this record keeps its AccountId empty: the run copied the first 5 ' +
                'Account records by Id; copy more of them per object to take it in.',
            },
          ],
          leftEmpty: 3,
        },
      });
      // What the target holds says the same: three opportunities, none with an account.
      const opportunities = [...held.values()].filter((row) => String(row['Id']).startsWith('006'));
      expect(opportunities.map((row) => row['AccountId'] ?? null)).toEqual([null, null, null]);
    });

    it('says them on its summary, under a line that counts them left empty, not refused', async () => {
      orgs();

      await main(argv());

      const printed = out.join('');
      expect(printed).toContain(`  ${'Opportunity'.padEnd(28)} lookups filled 0  left empty 3\n`);
      expect(printed).toContain('      PARENT_OUTSIDE_RUN [AccountId] x3: the Account record its');
    });

    it('sends no update for a lookup nothing in the run can fill', async () => {
      const { update } = orgs();

      await main(argv('--json'));

      expect(update).not.toHaveBeenCalled();
    });
  });
});

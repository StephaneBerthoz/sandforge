import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./sfSession.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./sfSession.js')>();
  return { ...actual, loadOrg: vi.fn(actual.loadOrg), makeConn: vi.fn(actual.makeConn) };
});
// What the target runs, as the reader Forge's clone command reads it with
// would answer it: nothing, here.
vi.mock('./sandforge-clone.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./sandforge-clone.js')>()),
  targetAutomationReader: () => ({
    read: async (_org: string, objects: string[]) => ({
      objectsRead: objects,
      objects: [],
      unread: [],
      conditionsNotRead: 0,
      conditionsBound: 25,
      requests: 4,
    }),
  }),
}));

import { loadOrg, makeConn } from './sfSession.js';
import { main } from './sandforge-autopilot';
import { EMAIL_ORG_ROWS, emailOrg } from '../src/test/emailOrg';
import { fitConnection } from '../src/test/fitOrg';
import { describeOf } from '../src/test/largeOrg';

/*
 * A target that closes a list of the addresses of an email to the user of the
 * run: each email goes in without it, and Salesforce takes no relation of an
 * address its email does not hold. The plan and its dry run counted those
 * relations among the records to write, and the run wrote none. Two of the
 * five are by address alone, which Salesforce writes itself: of the eight
 * records in the source, a run writes six at most.
 */

const argv = (...rest: string[]) => [
  'node',
  'sandforge-autopilot.ts',
  '--source',
  'SRC',
  '--target',
  'TGT',
  ...['Contact', 'EmailMessage', 'EmailMessageRelation'].flatMap((name) => ['--object', name]),
  ...rest,
];

/** The two orgs, the target closing `closed` to its user; `refused` is what the source answers no count of. */
function orgs(closed: readonly string[], refused?: RegExp, inSource = emailOrg(EMAIL_ORG_ROWS)) {
  const source = fitConnection(inSource);
  const answered = source.conn.query;
  source.conn.query = async (soql: string) => {
    if (refused?.test(soql)) throw new Error('QUERY_TIMEOUT');
    return answered(soql);
  };
  const inTarget = emailOrg({}, closed);
  const target = fitConnection(inTarget);
  let made = 0;
  const targetConn = {
    ...target.conn,
    query: async (soql: string) =>
      soql.includes('FROM Organization')
        ? { records: [{ Id: '00D000000000001AAA', IsSandbox: true }], totalSize: 1, done: true }
        : soql.includes('FROM User')
          ? // The target holds none of the source's users.
            { records: [], totalSize: 0, done: true }
          : target.conn.query(soql),
    request: async () => ({
      DataStorageMB: { Max: 200, Remaining: 150 },
      DailyApiRequests: { Max: 15_000, Remaining: 14_000 },
    }),
    sobject: (name: string) => ({
      describe: async () => describeOf(inTarget, name),
      create: async (records: unknown[]) =>
        records.map(() => ({
          id: `${name === 'Contact' ? '003' : '02s'}TGT${String(++made).padStart(9, '0')}AAA`,
          success: true,
          errors: [],
        })),
    }),
  };
  vi.mocked(loadOrg).mockImplementation(async (alias) => ({
    alias,
    username: `${alias}@example.invalid`,
    accessToken: 'token',
    instanceUrl: 'https://example.invalid',
  }));
  vi.mocked(makeConn).mockImplementation(
    (session) => (session.alias === 'SRC' ? source.conn : targetConn) as never,
  );
  return source;
}

/** What the dry run prints under `--json`, as far as these tests read it. */
interface Printed {
  graph: {
    nodes: Array<{ objectApiName: string; recordCount: number }>;
    stats: { totalRecords: number };
  };
  plan: { totalRecords: number };
  writeGate: {
    records: number;
    storage: { estimateMB: number };
    refusalCodes: string[];
    sourceApiRequests?: { estimate: number };
    sourceRequestsRead?: { emailRelations?: number; leftToThePlatform?: number };
  };
  emailRelationsWithoutAddress?: number;
  emailRelationsNotCounted?: string;
  emailRelationsUntied?: number;
  emailRelationsMayBeUntied?: number;
  leftToThePlatform?: Array<{ objectApiName: string; rows: number; note: string }>;
}

const RELATION = 'EmailMessageRelation';

/** The source, two of its relations of emails tied to a user, whom no plan copies. */
function withAUser() {
  const [first] = EMAIL_ORG_ROWS[RELATION];
  const tied = ['0CZ000000000006AAA', '0CZ000000000007AAA'].map((Id) => ({
    ...first,
    Id,
    RelationId: '005000000000001AAA',
  }));
  const org = emailOrg({ ...EMAIL_ORG_ROWS, [RELATION]: [...EMAIL_ORG_ROWS[RELATION], ...tied] });
  const relation = org.objects.get(RELATION);
  if (relation) {
    relation.fields = relation.fields.map((field) =>
      field.name === 'RelationId' ? { ...field, referenceTo: ['Contact', 'Lead', 'User'] } : field,
    );
  }
  return org;
}

describe('sandforge-autopilot — the email relations its run leaves out for want of an address', () => {
  let out: string[];
  let journals: string | undefined;

  beforeEach(() => {
    journals = process.env['SANDFORGE_JOURNAL_DIR'];
    process.env['SANDFORGE_JOURNAL_DIR'] = mkdtempSync(join(tmpdir(), 'autopilot-relations-'));
    out = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      out.push(String(chunk));
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  });

  afterEach(() => {
    process.env['SANDFORGE_JOURNAL_DIR'] = journals;
    process.exitCode = undefined;
    vi.restoreAllMocks();
  });

  const dryRun = async (...flags: string[]): Promise<Printed> => {
    out = [];
    await main(argv('--dry-run', '--json', ...flags));
    return JSON.parse(out.join('')) as Printed;
  };

  it('counts them apart, off the records to write, their object and the storage they take', async () => {
    orgs([]);
    const all = await dryRun();
    expect(all).toMatchObject({ plan: { totalRecords: 6 }, writeGate: { records: 6 } });
    expect(all).not.toHaveProperty('emailRelationsWithoutAddress');
    expect(all.leftToThePlatform).toEqual([
      {
        objectApiName: RELATION,
        rows: 2,
        note: expect.stringMatching(/^2 email relations left out: the platform writes them itself/),
      },
    ]);

    orgs(['ToAddress']);
    const plan = await dryRun();

    expect(plan.emailRelationsWithoutAddress).toBe(2);
    expect(plan.leftToThePlatform).toEqual(all.leftToThePlatform);
    expect(plan.plan.totalRecords).toBe(4);
    expect(plan.graph.stats.totalRecords).toBe(4);
    expect(
      plan.graph.nodes.find(({ objectApiName }) => objectApiName === 'EmailMessageRelation')
        ?.recordCount,
    ).toBe(1);
    expect(plan.writeGate.records).toBe(4);
    expect(plan.writeGate.storage.estimateMB).toBeLessThan(all.writeGate.storage.estimateMB);
    // The run reads them all the same, and their count is said beside.
    expect(plan.writeGate.sourceApiRequests).toEqual(all.writeGate.sourceApiRequests);
    expect(plan.writeGate.sourceRequestsRead).toMatchObject({
      emailRelations: 1,
      leftToThePlatform: 1,
    });
  });

  it('counts apart those tied to a user the target does not hold, in every total of the plan', async () => {
    orgs([], undefined, withAUser());

    // Ten in the source, two of which the run ties to nobody, and two by address alone.
    const plan = await dryRun('--max-total', '6');
    expect(plan).toMatchObject({
      emailRelationsUntied: 2,
      leftToThePlatform: [{ rows: 2 }],
      plan: { totalRecords: 6 },
      graph: { stats: { totalRecords: 6 } },
      writeGate: { records: 6, refusalCodes: [] },
    });
    expect(plan).not.toHaveProperty('emailRelationsMayBeUntied');

    out = [];
    await main(argv('--dry-run'));
    const printed = out.join('');
    expect(printed).toMatch(/plan: \d wave\(s\), 6 record\(s\)\n/);
    expect(printed).toContain('write gate: 6 record(s) to write to TGT');
    expect(printed).toMatch(/ {2}2 email relations [^\n]*no match was found in the target/);
    expect(printed).toContain('Would copy 6 records in 3 objects');
  });

  it('says how many may be tied to nobody, at most, where the source refuses to name them', async () => {
    orgs([], /^SELECT Id, RelationId, RelationType /, withAUser());

    const plan = await dryRun();
    expect(plan).toMatchObject({ emailRelationsMayBeUntied: 5, writeGate: { records: 8 } });
    expect(plan).not.toHaveProperty('emailRelationsUntied');
  });

  it('says them in the lines of the plan, and leaves them out of its verdict', async () => {
    orgs(['ToAddress']);

    await main(argv('--dry-run'));

    const printed = out.join('');
    expect(printed).toMatch(/plan: \d wave\(s\), 4 record\(s\)\n/);
    expect(printed).toContain('write gate: 4 record(s) to write to TGT');
    expect(printed).toContain(
      '  2 email relations not written: their email in the target does not hold their address',
    );
    expect(printed).toContain(
      `  not counted: ${RELATION}, 2 email relations left out: the platform writes them itself`,
    );
    expect(printed).toContain(
      'the read of the email relations and the count of the records the run leaves to the platform',
    );
    expect(printed).toContain('Would copy 4 records in 3 objects');
  });

  it('holds --max-total to the records it writes', async () => {
    orgs(['ToAddress']);

    expect((await dryRun('--max-total', '4')).writeGate.refusalCodes).toEqual([]);
    expect((await dryRun('--max-total', '3')).writeGate.refusalCodes).toEqual([
      'MAX_TOTAL_EXCEEDED',
    ]);
  });

  it('counts them again of the records a fit keeps', async () => {
    orgs(['ToAddress']);

    const plan = await dryRun('--fit-cap', 'EmailMessageRelation=4');

    // Of the four it keeps, two of an address left out and one by address alone.
    expect(plan.emailRelationsWithoutAddress).toBe(2);
    expect(plan.leftToThePlatform).toMatchObject([{ rows: 1 }]);
    expect(
      plan.graph.nodes.map(({ objectApiName, recordCount }) => [objectApiName, recordCount]),
    ).toEqual(
      expect.arrayContaining([
        ['EmailMessage', 2],
        ['EmailMessageRelation', 1],
      ]),
    );
    expect(plan.plan.totalRecords).toBe(4);
    expect(plan.writeGate.records).toBe(4);
  });

  it('fits the plan to the records it writes: one that fits without them is not cut', async () => {
    orgs(['ToAddress']);
    const fitted = async (...flags: string[]) => {
      const plan = await dryRun('--fit', 'share', ...flags);
      const { refusalCodes, records, sourceRequestsRead } = plan.writeGate;
      return { refusalCodes, records, counts: sourceRequestsRead?.emailRelations };
    };

    // Eight records in the source, four of them written.
    expect(await fitted('--max-total', '4')).toEqual({ refusalCodes: [], records: 4, counts: 1 });
    const cut = await fitted('--max-total', '3');
    expect(cut).toMatchObject({ refusalCodes: [], counts: 1 });
    expect(cut.records).toBeLessThanOrEqual(3);
  });

  it('counts them among the records to write where the source refused to count them, and says so', async () => {
    orgs(['ToAddress'], /RelationType IN/);

    const plan = await dryRun();
    expect(plan.writeGate.records).toBe(6);
    expect(plan).not.toHaveProperty('emailRelationsWithoutAddress');
    expect(plan.emailRelationsNotCounted).toBe('QUERY_TIMEOUT');

    out = [];
    await main(argv('--dry-run'));
    expect(out.join('')).toContain(
      '  the email relations that go in with no address could not be counted (QUERY_TIMEOUT): ' +
        'they are among the records above, and the run writes none of them',
    );
  });

  it('counts, in a run the source stops answering, no more records than its plan had to write', async () => {
    // The page of the relations the run reads, not the plan's count of them.
    orgs(['ToAddress'], /^SELECT (?!COUNT).*FROM EmailMessageRelation .*ORDER BY Id/);

    await main(argv('--json'));

    const { result } = JSON.parse(out.join('')) as {
      result: { totalSuccess: number; totalNotSent?: number };
    };
    // Four to write: the contact and the two emails went in, one relation did not.
    expect(result).toMatchObject({ totalSuccess: 3, totalNotSent: 1 });
  });
});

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

import { loadOrg, makeConn } from './sfSession.js';
import { main, sourceReadsLine } from './sandforge-autopilot';
import { commandOf } from './invocation.js';
import { fitConnection, fitOrg } from '../src/test/fitOrg';
import { describeOf, type LargeOrgField, type LargeOrgRow } from '../src/test/largeOrg';

/*
 * A target that requires a field its source does not have. A plan of 1,287
 * records said a real run would go and named no field, and its run wrote 2:
 * the accounts were refused, REQUIRED_FIELD_MISSING, and all under them held
 * back.
 */

const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const ONLY = 'Target_Only__c';

/** Two accounts, five contacts and four cases: what hangs from an account, and what does not. */
const ROWS: Record<string, LargeOrgRow[]> = {
  Account: [
    { Id: id('001', 1), Name: 'One' },
    { Id: id('001', 2), Name: 'Two' },
  ],
  Contact: [
    { Id: id('003', 1), Name: 'Of One', AccountId: id('001', 1) },
    { Id: id('003', 2), Name: 'Of Two', AccountId: id('001', 2) },
    { Id: id('003', 3), Name: 'Alone' },
    // Of no account, under a contact that stays out with its own.
    { Id: id('003', 4), Name: 'Under Of One', ReportsToId: id('003', 1) },
    { Id: id('003', 5), Name: 'Under Alone', ReportsToId: id('003', 3) },
  ],
  Case: [
    { Id: id('500', 1), AccountId: id('001', 1), ContactId: null },
    { Id: id('500', 2), AccountId: null, ContactId: id('003', 4) },
    { Id: id('500', 3), AccountId: null, ContactId: id('003', 3) },
    { Id: id('500', 4), AccountId: null, ContactId: null },
  ],
};

/** The field, on the target alone, as its describe gives it. */
const REQUIRED: LargeOrgField = {
  name: ONLY,
  label: 'Target only',
  type: 'string',
  referenceTo: [],
  relationshipName: null,
  nillable: false,
  createable: true,
  updateable: true,
  unique: false,
  externalId: false,
  cascadeDelete: false,
  defaultValue: null,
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
  'Contact',
  '--object',
  'Case',
  ...rest,
];

/** The read of an object's lookups alone, which counts the records under those refused. */
const READS_LOOKUPS_OF: Record<string, RegExp> = {
  Contact: /^SELECT Id(, (AccountId|ReportsToId)){2} FROM Contact /,
  Case: /^SELECT Id(, (AccountId|ContactId|ParentId)){3} FROM Case /,
};

/** What the command prints under `--json`, as far as these tests read it. */
interface Printed {
  requiredInTarget?: unknown;
  writeGate: { records: number; refusals: unknown[]; sourceRequestsRead?: unknown };
  result: {
    totalSuccess: number;
    totalFailure: number;
    objectOutcomes: Record<string, { written: number; failed: number }>;
  };
}

/**
 * The two orgs, the target requiring what `requires` lists, object by object:
 * a record created without one is refused as the org refuses it.
 */
function orgs(
  requires: Record<string, LargeOrgField[]>,
  /** The objects whose lookups the source gives no plan, each read of them timing out. */
  lookupsUnread: readonly string[] = [],
  /** The source: its rows, and the fields it has beside, object by object. */
  {
    rows = ROWS,
    has = {},
    timesOut,
  }: {
    rows?: typeof ROWS;
    has?: Record<string, LargeOrgField[]>;
    /** The statements it does not answer in time. */
    timesOut?: RegExp;
  } = {},
) {
  const inSource = fitOrg(rows);
  for (const [name, fields] of Object.entries(has)) {
    inSource.objects.get(name)?.fields.push(...fields);
  }
  const source = fitConnection(inSource);
  const answered = source.conn.query;
  source.conn.query = async (soql: string) => {
    if (timesOut?.test(soql) || lookupsUnread.some((name) => READS_LOOKUPS_OF[name]?.test(soql))) {
      throw new Error('QUERY_TIMEOUT');
    }
    return answered(soql);
  };
  const inTarget = fitOrg({});
  for (const [name, fields] of Object.entries(requires)) {
    inTarget.objects.get(name)?.fields.push(...fields);
  }
  const target = fitConnection(inTarget);
  let next = 0;
  const targetConn = {
    ...target.conn,
    query: async (soql: string) =>
      soql.includes('FROM Organization')
        ? { records: [{ Id: '00D000000000001AAA', IsSandbox: true }], totalSize: 1, done: true }
        : target.conn.query(soql),
    request: vi.fn(async () => ({
      DataStorageMB: { Max: 200, Remaining: 150 },
      DailyApiRequests: { Max: 15_000, Remaining: 14_000 },
    })),
    sobject: (name: string) => ({
      describe: async () => describeOf(inTarget, name),
      create: async (records: Array<Record<string, unknown>>) =>
        records.map((record) => {
          const lacks = (requires[name] ?? [])
            .filter((field) => !field.nillable && (record[field.name] ?? null) === null)
            .map((field) => field.name);
          return lacks.length > 0
            ? {
                success: false,
                errors: [
                  {
                    statusCode: 'REQUIRED_FIELD_MISSING',
                    message: `Required fields are missing: [${lacks.join(', ')}]`,
                    fields: lacks,
                  },
                ],
              }
            : { id: id('zzz', ++next), success: true, errors: [] };
        }),
      update: async (records: Array<{ Id: string }>) =>
        records.map((record) => ({ id: record.Id, success: true, errors: [] })),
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
  return { source };
}

describe('sandforge-autopilot — a field only the target requires', () => {
  let out: string[];

  beforeEach(() => {
    out = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      out.push(String(chunk));
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    readAutomation.mockReset();
    readAutomation.mockResolvedValue({
      objectsRead: ['Contact', 'Case'],
      objects: [],
      unread: [],
      conditionsNotRead: 0,
      conditionsBound: 25,
      requests: 4,
    });
  });

  afterEach(() => {
    process.exitCode = undefined;
    vi.restoreAllMocks();
  });

  it('names it in the dry run with the records left out, those under them included, as many as the run leaves out', async () => {
    orgs({ Account: [REQUIRED] });

    await main(argv('--dry-run', '--json'));
    const plan = JSON.parse(out.join('')) as Printed;

    expect(plan.requiredInTarget).toEqual({
      fields: [
        {
          objectApiName: 'Account',
          field: ONLY,
          type: 'string',
          reason: 'notInSource',
          records: 2,
        },
      ],
      heldBack: [
        { objectApiName: 'Account', records: 2 },
        { objectApiName: 'Contact', records: 3, under: ['Account', 'Contact'] },
        { objectApiName: 'Case', records: 2, under: ['Account', 'Contact'] },
      ],
    });
    // The run goes, and says it is refused nothing whole.
    expect(plan.writeGate).toMatchObject({ records: 11, refusals: [] });

    out = [];
    await main(argv('--json'));
    const run = JSON.parse(out.join('')) as Printed;
    expect(run.result).toMatchObject({ totalSuccess: 4, totalFailure: 7 });
    expect(
      Object.fromEntries(
        Object.entries(run.result.objectOutcomes).map(([name, { failed }]) => [name, failed]),
      ),
    ).toEqual({ Account: 2, Contact: 3, Case: 2 });
    // And its summary holds what its plan said.
    expect(run.requiredInTarget).toEqual(plan.requiredInTarget);
  });

  it('says it in the lines of the plan, and in the verdict it ends on', async () => {
    orgs({ Account: [REQUIRED] });

    await main(argv('--dry-run'));

    const printed = out.join('');
    expect(printed).toContain(
      'fields TGT requires that records of this run would go without: it refuses each of them, ' +
        'REQUIRED_FIELD_MISSING, and the run holds back the records that name one\n' +
        `  Account.${ONLY} (string): the source has no field of that name, or hides it from the ` +
        'user the run reads as\n' +
        '  left out for them: up to 2 Account records; up to 3 Contact records naming Account or ' +
        'Contact; up to 2 Case records naming Account or Contact\n' +
        '  to keep them, make the field optional in TGT, or copy with sandforge clone, which takes ' +
        'a value for it (defaultValues, in its --config)\n',
    );
    expect(printed.trimEnd().split('\n').slice(-4)).toEqual([
      'Would copy 4 records in 2 objects (Contact 2, Case 2). 7 records would fail, as said above.',
      'A real run would go without them, unless the fields only TGT requires, named above, are ' +
        'made optional there.',
      'To run it:',
      `  ${commandOf('autopilot')} --source SRC --target TGT --object Contact --object Case`,
    ]);
  });

  it('ends as its run would: 0, 3 under --fail-on-partial, and 1 when no record would be written', async () => {
    const some = { Account: [REQUIRED] };
    const all = { Account: [REQUIRED], Contact: [REQUIRED], Case: [REQUIRED] };
    for (const [requires, flags, code] of [
      [some, [], 0],
      [some, ['--fail-on-partial'], 3],
      [all, [], 1],
      [{}, ['--fail-on-partial'], 0],
    ] as const) {
      const ended: Array<string | number> = [];
      for (const dryRun of [['--dry-run'], []]) {
        orgs(requires);
        process.exitCode = undefined;
        await main(argv(...flags, ...dryRun));
        ended.push(process.exitCode ?? 0);
      }
      expect(ended).toEqual([code, code]);
    }
  });

  it('ends as its run would where the lookups that hold records back were not read, never on the most they may hold', async () => {
    for (const [lookupsUnread, flags, code] of [
      [['Contact', 'Case'], [], 0],
      [['Contact'], [], 0],
      [['Contact', 'Case'], ['--fail-on-partial'], 3],
    ] as const) {
      const ended: Array<string | number> = [];
      for (const dryRun of [['--dry-run'], []]) {
        orgs({ Account: [REQUIRED] }, lookupsUnread);
        process.exitCode = undefined;
        await main(argv(...flags, ...dryRun));
        ended.push(process.exitCode ?? 0);
      }
      expect(ended).toEqual([code, code]);
    }
    // The run wrote what the plan could not count.
    expect(out.join('')).toContain('written: 4');
  });

  it('says the least and the most a run would copy where it could not count, and gives its line', async () => {
    orgs({ Account: [REQUIRED] }, ['Contact', 'Case']);
    await main(argv('--dry-run'));

    expect(out.join('').trimEnd().split('\n').slice(-4)).toEqual([
      'Would copy at most 9 records in 2 objects (Contact 0 to 5, Case 0 to 4), and maybe none. ' +
        'At least 2 records would fail, and at most 11, as said above: the records of Contact, ' +
        'Case were not read.',
      'A real run would go without them, and may copy none, unless the fields only TGT requires, ' +
        'named above, are made optional there.',
      'To run it:',
      `  ${commandOf('autopilot')} --source SRC --target TGT --object Contact --object Case`,
    ]);

    // Its contacts alone unread, a case that names neither goes for sure, and one of an account stays.
    out = [];
    orgs({ Account: [REQUIRED] }, ['Contact']);
    await main(argv('--dry-run'));

    expect(out.join('').trimEnd().split('\n').slice(-4, -2)).toEqual([
      'Would copy at least 1 record, and at most 8 in 2 objects (Contact 0 to 5, Case 1 to 3). ' +
        'At least 3 records would fail, and at most 10, as said above: the records of Contact ' +
        'were not read.',
      'A real run would go without them, unless the fields only TGT requires, named above, are ' +
        'made optional there.',
    ]);
  });

  it('gives no line to run when no record would be written', async () => {
    orgs({ Account: [REQUIRED], Contact: [REQUIRED], Case: [REQUIRED] });

    await main(argv('--dry-run'));

    const lines = out.join('').trimEnd().split('\n');
    expect(lines.slice(-2)).toEqual([
      'Would copy no record. 11 records would fail, as said above.',
      'A real run would fail too: fix what the lines above name, then run the dry run again.',
    ]);
  });

  /** The source has the field too, optional, and holds a value in it on one account of the two. */
  const ONE_EMPTY = {
    rows: {
      ...ROWS,
      Account: ROWS.Account.map((row, at) => ({ ...row, [ONLY]: at === 0 ? null : 'Held' })),
    },
    has: { Account: [{ ...REQUIRED, nillable: true }] },
  };

  it('counts the records that leave empty a field the source has too, and leaves out as many as the run', async () => {
    orgs({ Account: [REQUIRED] }, [], ONE_EMPTY);

    await main(argv('--dry-run', '--json'));
    const plan = JSON.parse(out.join('')) as Printed;

    expect(plan.requiredInTarget).toEqual({
      fields: [
        {
          objectApiName: 'Account',
          field: ONLY,
          type: 'string',
          reason: 'emptyInSource',
          records: 1,
        },
      ],
      heldBack: [
        { objectApiName: 'Account', records: 1 },
        { objectApiName: 'Contact', records: 2, under: ['Account', 'Contact'] },
        { objectApiName: 'Case', records: 2, under: ['Account', 'Contact'] },
      ],
    });

    out = [];
    await main(argv('--json'));
    const run = JSON.parse(out.join('')) as Printed;
    expect(run.result).toMatchObject({ totalSuccess: 6, totalFailure: 5 });
    expect(
      Object.fromEntries(
        Object.entries(run.result.objectOutcomes).map(([name, { failed }]) => [name, failed]),
      ),
    ).toEqual({ Account: 1, Contact: 2, Case: 2 });
    expect(run.requiredInTarget).toEqual(plan.requiredInTarget);
  });

  it('says of such a field how many records leave it empty, and that filling it keeps them', async () => {
    orgs({ Account: [REQUIRED] }, [], ONE_EMPTY);

    await main(argv('--dry-run'));

    const printed = out.join('');
    expect(printed).toContain(
      `  Account.${ONLY} (string): the source has it too, and leaves it empty, on up to 1 record\n` +
        '  left out for them: up to 1 Account record; up to 2 Contact records naming Account or ' +
        'Contact; up to 2 Case records naming Account or Contact\n' +
        '  to keep them, make the field optional in TGT, fill it in the source on the records that ' +
        'leave it empty, or copy with sandforge clone, which takes a value for it (defaultValues, ' +
        'in its --config)\n',
    );
    expect(printed.trimEnd().split('\n').slice(-4, -2)).toEqual([
      'Would copy 6 records in 3 objects (Contact 3, Case 2, Account 1). 5 records would fail, as ' +
        'said above.',
      'A real run would go without them, unless the fields TGT requires, named above, are made ' +
        'optional there, or filled in the source.',
    ]);

    // Filled there, as said: nothing stays out, in the plan nor in the run.
    const filled = ROWS.Account.map((row) => ({ ...row, [ONLY]: 'Held' }));
    orgs({ Account: [REQUIRED] }, [], { ...ONE_EMPTY, rows: { ...ROWS, Account: filled } });
    out = [];
    await main(argv('--dry-run'));
    expect(out.join('')).toContain('Would copy 11 records in 3 objects');
    expect(out.join('')).not.toContain(ONLY);
    out = [];
    await main(argv('--json'));
    expect((JSON.parse(out.join('')) as Printed).result).toMatchObject({
      totalSuccess: 11,
      totalFailure: 0,
    });
  });

  /** Both orgs require the field, every account holds a value in it, and the source does not say so in time. */
  const NOT_READ = {
    rows: { ...ROWS, Account: ROWS.Account.map((row) => ({ ...row, [ONLY]: 'Held' })) },
    has: { Account: [REQUIRED] },
    timesOut: new RegExp(`^SELECT (COUNT\\(\\)|Id, ${ONLY}) FROM Account`),
  };

  it('says that it could not read which records leave a field empty, never that the source leaves it empty', async () => {
    orgs({ Account: [REQUIRED] }, [], NOT_READ);

    await main(argv('--dry-run'));

    const printed = out.join('');
    expect(printed).toContain(
      'fields TGT requires that records of this run would go without: it refuses each of them, ' +
        'REQUIRED_FIELD_MISSING, and the run holds back the records that name one\n' +
        `  Account.${ONLY} (string): the source has it too, and SandForge could not read which ` +
        'records leave it empty: 2 records at most\n',
    );
    expect(printed).toContain('the records of Account were not read (QUERY_TIMEOUT)');
    expect(printed).not.toContain('leaves it empty');
    expect(printed.trimEnd().split('\n').slice(-4, -2)).toEqual([
      'Would copy at least 4 records, and at most 11 in 3 objects (Contact 2 to 5, Case 2 to 4, ' +
        'Account 0 to 2). At most 7 records would fail, as said above: the records of Account ' +
        'were not read.',
      'A real run would go without them, unless the fields TGT requires, named above, are made ' +
        'optional there, or filled in the source.',
    ]);
  });

  it('ends 0 under --fail-on-partial on a field it could not read, as the run whose every record holds one does', async () => {
    const ended: Array<string | number> = [];
    for (const dryRun of [['--dry-run'], []]) {
      orgs({ Account: [REQUIRED] }, [], NOT_READ);
      process.exitCode = undefined;
      await main(argv('--fail-on-partial', ...dryRun));
      ended.push(process.exitCode ?? 0);
    }
    expect(ended).toEqual([0, 0]);

    // A record counted without the field is refused for sure, whichever it is.
    orgs({ Contact: [REQUIRED] }, [], {
      rows: {
        ...ROWS,
        Contact: ROWS.Contact.map((row, n) => ({ ...row, [ONLY]: n ? 'Held' : null })),
      },
      has: { Contact: [REQUIRED] },
      timesOut: new RegExp(`^SELECT Id(, ${ONLY})? FROM Contact`),
    });
    process.exitCode = undefined;
    await main(argv('--fail-on-partial', '--dry-run'));
    expect(process.exitCode).toBe(3);
  });

  it('says nothing, and reads nothing more, once the field is optional or filled in by the org', async () => {
    const alike = orgs({});
    await main(argv('--dry-run', '--json'));
    for (const field of [
      { ...REQUIRED, nillable: true },
      { ...REQUIRED, defaultedOnCreate: true },
    ]) {
      const { source } = orgs({ Account: [field] });
      out = [];

      await main(argv('--dry-run', '--json'));

      const plan = JSON.parse(out.join('')) as Printed;
      expect(plan).not.toHaveProperty('requiredInTarget');
      expect(plan.writeGate.sourceRequestsRead).not.toHaveProperty('required');
      expect(source.calls.queries).toEqual(alike.source.calls.queries);
    }
  });

  it('counts the requests that read the records under those refused with what the plan read of the source', async () => {
    orgs({ Account: [REQUIRED] });

    await main(argv('--dry-run', '--json'));

    const plan = JSON.parse(out.join('')) as Printed;
    expect(plan.writeGate.sourceRequestsRead).toMatchObject({ required: 2 });
    const line = sourceReadsLine({ verdict: 'unread', estimate: 4, unread: 'refused' }, 'SRC', {
      scan: 3,
      required: 2,
    });
    expect(line).toContain(
      'beside them, the scan and the read of the records a required field leaves out read 5 ' +
        'request(s) of SRC to make the plan',
    );
  });
});

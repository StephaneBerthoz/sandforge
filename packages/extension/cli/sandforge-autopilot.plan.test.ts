import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('./sfSession.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./sfSession.js')>();
  return { ...actual, loadOrg: vi.fn(actual.loadOrg), makeConn: vi.fn(actual.makeConn) };
});
// What the target runs, as the reader Forge's clone command reads it with
// would answer: no automation, unless a test gives some.
const readAutomation = vi.hoisted(() => vi.fn());
vi.mock('./sandforge-clone.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./sandforge-clone.js')>()),
  targetAutomationReader: () => ({ read: readAutomation }),
}));

import type { ForgeTargetAutomation } from '@sandforge/shared';
import { loadOrg, makeConn } from './sfSession.js';
import {
  autopilotInterruptedLine,
  lookupsOutsideRunLines,
  main,
  parseArgs,
  sourceReadsLine,
} from './sandforge-autopilot';
import { keepStagingMark } from '../src/modules/checkpoint/stagingMarks.js';
import { countingConnection, largeOrg } from '../src/test/largeOrg';
import { commandOf } from './invocation.js';
import { LOCK_RESENDS_NOT_COUNTED } from '../src/core/engine/lockedRows';

/** What the target runs on the objects a plan writes. */
function automationOf(objects: ForgeTargetAutomation['objects']): ForgeTargetAutomation {
  return {
    objectsRead: objects.map((o) => o.objectApiName),
    objects,
    unread: [],
    conditionsNotRead: 0,
    conditionsBound: 25,
    requests: 4,
  };
}

const TARGET_ID = '00D000000000001AAA';

/** The command line, after the script's own two words. */
const argv = (...rest: string[]) => [
  'node',
  'sandforge-autopilot.ts',
  '--source',
  'SRC',
  '--target',
  'TGT',
  ...rest,
];

/**
 * A source and a target over the same large org, the target with
 * `remainingMB` of storage and `singleEmailsLeft` of its fifteen single emails.
 * The target says it is `kind`: a sandbox unless a test says otherwise.
 */
function orgs(
  remainingMB: number,
  singleEmailsLeft = 15,
  kind: Record<string, unknown> = { IsSandbox: true },
  leads?: number,
) {
  const org = largeOrg(leads === undefined ? {} : { leads });
  const source = countingConnection(org);
  const target = countingConnection(org);
  const create = vi.fn(
    async (
      records: unknown[],
    ): Promise<Array<{ id?: string; success: boolean; errors: unknown[] }>> =>
      records.map((_, i) => ({ id: `new-${i}`, success: true, errors: [] })),
  );
  const conn = {
    ...target.conn,
    // What the target says it is, which the run is refused on before its scan.
    query: async (soql: string) =>
      soql.includes('FROM Organization')
        ? {
            records: [{ Id: TARGET_ID, ...kind }],
            totalSize: 1,
            done: true as const,
          }
        : target.conn.query(soql),
    request: vi.fn(async (): Promise<Record<string, unknown>> => ({
      DataStorageMB: { Max: 200, Remaining: remainingMB },
      SingleEmail: { Max: 15, Remaining: singleEmailsLeft },
    })),
    sobject: (name: string) => ({ ...target.conn.sobject(name), create }),
  };
  vi.mocked(loadOrg).mockImplementation(async (alias) => ({
    alias,
    username: `${alias}@example.invalid`,
    accessToken: 'token',
    instanceUrl: 'https://example.invalid',
  }));
  vi.mocked(makeConn).mockImplementation(
    (session) => (session.alias === 'SRC' ? source.conn : conn) as never,
  );
  return { source, create, limits: conn.request };
}

describe('sandforge-autopilot — what a plan copies', () => {
  let out: string[];

  beforeEach(() => {
    out = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      out.push(String(chunk));
      return true;
    });
    readAutomation.mockReset();
    readAutomation.mockResolvedValue(automationOf([]));
  });

  afterEach(() => {
    process.exitCode = undefined;
    vi.restoreAllMocks();
  });

  it('neutralizes emails and phone numbers unless --keep-contact-points is given', () => {
    expect(parseArgs(argv('--object', 'Lead')).keepContactPoints).toBe(false);
    expect(parseArgs(argv('--object', 'Lead', '--keep-contact-points')).keepContactPoints).toBe(
      true,
    );
  });

  it('takes the bounds of the walk and the most records a run writes', () => {
    expect(parseArgs(argv('--object', 'Lead'))).toMatchObject({
      maxDepth: 5,
      maxObjects: 50,
      maxTotal: 10_000,
    });
    expect(
      parseArgs(
        argv('--object', 'Lead', '--max-depth', '2', '--max-objects', '8', '--max-total', '40'),
      ),
    ).toMatchObject({ maxDepth: 2, maxObjects: 8, maxTotal: 40 });
  });

  it('takes the records of a selected object it copies at most, 50 000 unless said, a million at most', () => {
    // Fixed at 50 000 by Id, a table of millions had no way to more.
    expect(parseArgs(argv('--object', 'Lead')).maxRecordsPerObject).toBe(50_000);
    expect(
      parseArgs(argv('--object', 'Lead', '--max-records-per-object', '250000')).maxRecordsPerObject,
    ).toBe(250_000);
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => {
      throw new Error('exit');
    }) as never);
    const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    expect(() =>
      parseArgs(argv('--object', 'Lead', '--max-records-per-object', '1000001')),
    ).toThrow('exit');
    expect(exit).toHaveBeenCalledWith(2);
    expect(String(err.mock.calls[0]?.[0])).toBe(
      '--max-records-per-object takes a whole number of records, 1 to 1000000.\n',
    );
  });

  it('refuses --batch-size past 200, which one page of the source and one create call take at most', () => {
    expect(parseArgs(argv('--object', 'Lead', '--batch-size', '200')).batchSize).toBe(200);
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => {
      throw new Error('exit');
    }) as never);
    const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    expect(() => parseArgs(argv('--object', 'Lead', '--batch-size', '201'))).toThrow('exit');
    expect(exit).toHaveBeenCalledWith(2);
    expect(String(err.mock.calls[0]?.[0])).toBe(
      '--batch-size takes a whole number of records, 1 to 200.\n',
    );
  });

  it('writes --batch-size records per create call, where every call took up to 200', async () => {
    const { source, create } = orgs(150);
    // The source pages by Id, as an org answers `FIELDS(ALL) … WHERE Id > …
    // LIMIT n`, which the fake org reads leniently and answers with no field.
    const connect = vi.mocked(makeConn).getMockImplementation() as typeof makeConn;
    vi.mocked(makeConn).mockImplementation((session) => {
      if (session.alias !== 'SRC') return connect(session);
      return {
        ...source.conn,
        query: async (soql: string) => {
          if (!soql.includes('ORDER BY Id LIMIT')) return source.conn.query(soql);
          const after = /WHERE Id > '(\w+)'/.exec(soql)?.[1];
          const limit = Number(/LIMIT (\d+)$/.exec(soql)?.[1] ?? Infinity);
          const read = await source.conn.query(
            soql
              .replace('FIELDS(ALL)', 'Id, LastName, Company')
              .replace(/ WHERE Id > '\w+'/, '')
              .replace(/ LIMIT \d+$/, ''),
          );
          const rows = read.records.filter((r) => after === undefined || String(r['Id']) > after);
          return { ...read, records: rows.slice(0, limit), totalSize: rows.length };
        },
      } as never;
    });

    await main(argv('--object', 'Lead', '--batch-size', '20', '--json'));

    expect(create.mock.calls.map(([records]) => records.length)).toEqual([20, 10]);
    expect(JSON.parse(out.join(''))).toMatchObject({ result: { totalSuccess: 30 } });
  });

  it('says in --help that a selected object is copied to its first records by Id past the bound, not whole', () => {
    // "A selected object is copied whole": false past 50 000 records.
    let help = '';
    vi.spyOn(process, 'exit').mockImplementation((() => {
      throw new Error('exit');
    }) as never);
    vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => {
      help += chunk;
      return true;
    }) as never);
    expect(() => parseArgs(argv('--help'))).toThrow('exit');
    expect(help.replace(/\s+/g, ' ')).toContain(
      'A selected object is copied whole up to --max-records-per-object records, its first by ' +
        'Id past them, unless the plan is fitted.',
    );
    expect(help).not.toMatch(/A selected object is copied whole, unless/);
  });

  it('plans two objects of a large org as a bounded set, the parents counted by what they reference', async () => {
    // Run for real, the same request planned 601 objects and 2.6 million
    // records: every table the walk reached, whole.
    orgs(150);

    await main(argv('--object', 'Lead', '--object', 'Obj004__c', '--plan-only', '--json'));

    const printed = JSON.parse(out.join('')) as {
      graph: { nodes: Array<{ objectApiName: string; recordCount: number }> };
      plan: { totalRecords: number; scope: { leftEmpty: unknown[] } };
      writeGate: { records: number; refusals: string[] };
    };
    expect(printed.graph.nodes.length).toBeLessThanOrEqual(50);
    const postcodes = printed.graph.nodes.find((n) => n.objectApiName === 'PostalCode__c');
    expect(postcodes?.recordCount).toBe(4);
    expect(printed.plan.totalRecords).toBeLessThan(100);
    expect(printed.plan.scope.leftEmpty.length).toBeGreaterThan(0);
    expect(printed.writeGate).toMatchObject({ records: printed.plan.totalRecords, refusals: [] });
  });

  it('anonymizes the names, emails and phones of a lead under GDPR, without any AI scan', async () => {
    orgs(150);

    await main(argv('--object', 'Lead', '--compliance', 'gdpr', '--plan-only', '--json'));

    const printed = JSON.parse(out.join('')) as {
      plan: {
        anonymizationSummary: { totalPiiFields: number; notCovered?: unknown[] };
      };
    };
    expect(printed.plan.anonymizationSummary.totalPiiFields).toBeGreaterThanOrEqual(4);
    expect(printed.plan.anonymizationSummary.notCovered).toBeUndefined();
  });

  it("refuses a run past the target's data storage before it writes anything, under its code", async () => {
    const { create } = orgs(0.01);

    await expect(main(argv('--object', 'Lead', '--object', 'Obj004__c'))).rejects.toThrow(
      /^refused \(AUTOPILOT_STORAGE_EXCEEDED\): The records to write take about .*data storage.*Nothing was written\.$/,
    );
    expect(create).not.toHaveBeenCalled();

    // A CI job reads the code on stdout: it read an empty one, and a sentence.
    out.length = 0;
    await expect(main(argv('--object', 'Lead', '--object', 'Obj004__c', '--json'))).rejects.toThrow(
      /^refused \(AUTOPILOT_STORAGE_EXCEEDED\)/,
    );
    expect(JSON.parse(out.join('').slice(out.join('').lastIndexOf('\n{\n') + 1))).toMatchObject({
      tool: 'sandforge-autopilot',
      source: 'SRC',
      target: 'TGT',
      dryRun: false,
      refused: {
        code: 'AUTOPILOT_STORAGE_EXCEEDED',
        message: expect.stringMatching(/^The records to write take about/) as string,
      },
    });
    expect(create).not.toHaveBeenCalled();
  });

  it("refuses a run past the target's daily API requests before it writes anything", async () => {
    // The panel's run was held to them; the command line wrote until the
    // org answered REQUEST_LIMIT_EXCEEDED, part way through.
    const { create, limits } = orgs(150);
    limits.mockResolvedValue({
      DataStorageMB: { Max: 200, Remaining: 150 },
      DailyApiRequests: { Max: 15_000, Remaining: 1 },
      SingleEmail: { Max: 15, Remaining: 15 },
    });

    const run = main(argv('--object', 'Lead', '--object', 'Obj004__c'));

    await expect(run).rejects.toThrow(
      /^refused \(API_BUDGET_EXCEEDED\): The run takes about \d+ API requests.*REQUEST_LIMIT_EXCEEDED/,
    );
    const message = await run.then(
      () => '',
      (err: unknown) => String(err),
    );
    expect(message.match(/Nothing was written\./g)).toHaveLength(1);
    // The records the target refuses for a lock go again past the estimate:
    // said, with their bound, as the Sync command says them.
    expect(message).toContain(`${LOCK_RESENDS_NOT_COUNTED} Nothing was written.`);
    expect(create).not.toHaveBeenCalled();
  });

  it('reads the daily API requests on their own when the target says nothing of its storage, and says them with --plan-only', async () => {
    // A Standard User's limits list the daily requests and not the storage.
    const { limits } = orgs(150);
    limits.mockResolvedValue({ DailyApiRequests: { Max: 15_000, Remaining: 0 } });

    await main(argv('--object', 'Lead', '--plan-only', '--json'));

    const printed = JSON.parse(out.join('')) as {
      writeGate: { apiRequests: { verdict: string; remaining: number }; refusals: string[] };
    };
    expect(printed.writeGate.apiRequests).toMatchObject({ verdict: 'exceeds', remaining: 0 });
    expect(printed.writeGate.refusals.some((r) => r.includes('REQUEST_LIMIT_EXCEEDED'))).toBe(true);
  });

  it('refuses a run whose reads take more of the source’s daily API requests than it has left, and says them with --plan-only', async () => {
    // Autopilot reads every record it writes from the source, and only the
    // target's requests were judged: a source whose integrations had used
    // the day's requests would have seen the reads stop part way.
    const { source, create } = orgs(150);
    vi.spyOn(source.conn, 'request').mockResolvedValue({
      DailyApiRequests: { Max: 15_000, Remaining: 0 },
    } as never);

    await expect(main(argv('--object', 'Lead'))).rejects.toThrow(
      /^refused \(API_BUDGET_EXCEEDED\): The run reads the source records in about 1 API requests, and SRC has 0 of its 15000 daily requests left/,
    );
    expect(create).not.toHaveBeenCalled();

    out.length = 0;
    await main(argv('--object', 'Lead', '--plan-only'));
    expect(out.join('')).toContain(
      '  API requests read from the source: about 1, of the 0 SRC has left of its 15000 a day: ' +
        'more than it has left',
    );
    expect(out.join('')).toContain(
      'a real run would be refused (API_BUDGET_EXCEEDED): The run reads the source records',
    );
  });

  it('says beside the run’s reads of the source the requests the scan read of it to make the plan', async () => {
    // The scan's reads by id, and the rest of it, came before any gate, and
    // the line on the source said the run's reads alone.
    const { source } = orgs(150);
    vi.spyOn(source.conn, 'request').mockResolvedValue({
      DailyApiRequests: { Max: 15_000, Remaining: 14_000 },
    } as never);

    await main(argv('--object', 'Lead', '--object', 'Obj004__c', '--plan-only'));

    // With the dry run's read of both orgs' record types, a request of the source.
    const read =
      /the scan and the read of the record types read (\d+) request\(s\) of SRC to make the plan/.exec(
        out.join(''),
      );
    expect(out.join('')).toMatch(
      /\n {2}API requests read from the source: about \d+, of the 14000 SRC has left of its 15000 a day; beside them, the scan and the read of the record types read \d+ request\(s\) of SRC to make the plan\n/,
    );
    const scanned = Number(read?.[1]) - 1;
    expect(scanned).toBeGreaterThan(
      source.calls.queries.filter((q) => q.includes('WHERE Id IN (')).length,
    );

    out.length = 0;
    await main(argv('--object', 'Lead', '--object', 'Obj004__c', '--plan-only', '--json'));
    const printed = JSON.parse(out.join('')) as {
      writeGate: { sourceRequestsRead?: { scan: number } };
    };
    // Beside the scan, the dry run's read of both orgs' record types, one
    // request of the source: no object of this target has a type besides Master.
    expect(printed.writeGate.sourceRequestsRead).toEqual({
      scan: scanned,
      recordTypes: 1,
    });
  });

  it('names the scan and the fit beside the run’s reads of the source, or the one that read', () => {
    const api = { verdict: 'fits' as const, estimate: 2, remaining: 100, max: 15_000 };

    expect(sourceReadsLine(api, 'SRC', { scan: 9, fit: 18 })).toBe(
      '  API requests read from the source: about 2, of the 100 SRC has left of its 15000 a day; ' +
        'beside them, the scan and the fit read 27 request(s) of SRC to make the plan',
    );
    expect(sourceReadsLine(api, 'SRC', { fit: 18 })).toContain(
      'beside them, the fit read 18 request(s) of SRC',
    );
    expect(sourceReadsLine(api, 'SRC')).toBe(
      '  API requests read from the source: about 2, of the 100 SRC has left of its 15000 a day',
    );
    expect(sourceReadsLine(api, 'SRC', { scan: 9, fit: 18, recordTypes: 3 })).toContain(
      'beside them, the scan, the fit and the read of the record types read 30 request(s) of SRC',
    );
  });

  it('refuses a run past --max-total under its code, and says what a plan-only run would meet', async () => {
    const { create } = orgs(150);

    await expect(main(argv('--object', 'Lead', '--max-total', '5'))).rejects.toThrow(
      /^refused \(MAX_TOTAL_EXCEEDED\): The run would write 30 records, more than --max-total 5/,
    );
    expect(create).not.toHaveBeenCalled();

    out.length = 0;
    await expect(main(argv('--object', 'Lead', '--max-total', '5', '--json'))).rejects.toThrow(
      /^refused \(MAX_TOTAL_EXCEEDED\)/,
    );
    expect(JSON.parse(out.join('').slice(out.join('').lastIndexOf('\n{\n') + 1))).toMatchObject({
      refused: { code: 'MAX_TOTAL_EXCEEDED' },
    });

    out.length = 0;
    await main(argv('--object', 'Lead', '--max-total', '5', '--plan-only'));
    expect(out.join('')).toContain(
      'a real run would be refused (MAX_TOTAL_EXCEEDED): The run would write 30 records',
    );

    // With --json, beside its words, the code the real run above was refused with.
    out.length = 0;
    await main(argv('--object', 'Lead', '--max-total', '5', '--plan-only', '--json'));
    const planned = JSON.parse(out.join('')) as {
      writeGate: { refusals: string[]; refusalCodes: string[] };
    };
    expect(planned.writeGate.refusals).toEqual([
      expect.stringMatching(/^The run would write 30 records, more than --max-total 5/),
    ]);
    expect(planned.writeGate.refusalCodes).toEqual(['MAX_TOTAL_EXCEEDED']);
    // And under the keys every other dry run gives them.
    expect(planned).toMatchObject({
      wouldBeRefused: planned.writeGate.refusals,
      wouldBeRefusedCodes: ['MAX_TOTAL_EXCEEDED'],
    });
  });

  it('is refused in a sandbox marked Staging past 10,000 records, its plan saying so, unless the line accepts it', async () => {
    const lineOf = (...rest: string[]) =>
      argv('--object', 'Lead', '--max-total', '20000', '--json', ...rest);
    const many = (leads: number) => orgs(150, 15, { IsSandbox: true }, leads);
    /** What the run ended on, and the document it printed. */
    const said = async (line: string[]) => {
      out.length = 0;
      const thrown = await main(line).then(
        () => undefined,
        (err: Error) => err.message,
      );
      const printed = out.join('');
      return { thrown, json: JSON.parse(printed.slice(printed.lastIndexOf('\n{\n') + 1)) };
    };
    await keepStagingMark(TARGET_ID, true);
    try {
      const { create } = many(10_001);

      const refused = await said(lineOf());

      const { message } = refused.json.refused as { message: string };
      expect(refused.json.refused).toEqual({
        code: 'STAGING_UNCONFIRMED',
        message:
          'TGT is a sandbox marked Staging, which may hold real data. SandForge asks before an ' +
          'Autopilot run writes more than 10,000 records there. Run refused; give ' +
          '--accept-staging to run it all the same. No record was written.',
      });
      expect(refused.thrown).toBe(`refused (STAGING_UNCONFIRMED): ${message}`);
      expect(create).not.toHaveBeenCalled();

      expect((await said(lineOf('--dry-run'))).json).toMatchObject({
        wouldBeRefused: [message],
        wouldBeRefusedCodes: ['STAGING_UNCONFIRMED'],
      });

      const accepted = await said(lineOf('--dry-run', '--accept-staging'));
      expect(accepted.json).not.toHaveProperty('wouldBeRefused');

      // At the bound the panel asks nothing, and nor does the line.
      many(10_000);
      expect((await said(lineOf('--dry-run'))).json).not.toHaveProperty('wouldBeRefused');
    } finally {
      await keepStagingMark(TARGET_ID, false);
    }
  });

  it('ends a plan on 1 when its real run would be refused, and on 0 when it would go', async () => {
    // It ended on 0 whatever it said: a job that went on once the plan passed
    // started a run that was refused.
    orgs(150);
    const refused = argv('--object', 'Lead', '--max-total', '5');

    for (const flag of ['--dry-run', '--plan-only']) {
      process.exitCode = undefined;
      await main([...refused, flag]);
      expect(process.exitCode).toBe(1);
    }

    process.exitCode = undefined;
    out.length = 0;
    await main(argv('--object', 'Lead', '--dry-run', '--json'));
    expect(process.exitCode).toBeUndefined();
    expect(JSON.parse(out.join(''))).not.toHaveProperty('wouldBeRefused');
  });

  it('names every reason a run is refused for under its own code, the others under alsoRefused', async () => {
    // Past --max-total and the storage at once: a CI job told of one ran again for the other.
    const { create } = orgs(0.01);

    const run = main(argv('--object', 'Lead', '--max-total', '5', '--json'));
    const message = await run.then(
      () => '',
      (thrown: Error) => thrown.message,
    );

    expect(message.split('\n')).toEqual([
      expect.stringMatching(/^refused \(MAX_TOTAL_EXCEEDED\): .*Nothing was written\.$/),
      expect.stringMatching(/^refused \(AUTOPILOT_STORAGE_EXCEEDED\): .*Nothing was written\.$/),
    ]);
    expect(JSON.parse(out.join('').slice(out.join('').lastIndexOf('\n{\n') + 1))).toMatchObject({
      refused: { code: 'MAX_TOTAL_EXCEEDED' },
      alsoRefused: [{ code: 'AUTOPILOT_STORAGE_EXCEEDED' }],
    });
    expect(create).not.toHaveBeenCalled();
  });

  it("refuses a run the target's flows would send more emails for than it has left today, and says so with --plan-only", async () => {
    // Autopilot read none of the target's automation: thirty leads into a
    // Developer Edition whose lead flow sends an email for each would have
    // taken it past its fifteen single emails a day, nothing said.
    const { create } = orgs(150, 15);
    readAutomation.mockResolvedValue(
      automationOf([
        {
          objectApiName: 'Lead',
          flows: [
            {
              apiName: 'Lead_Welcome',
              label: 'Lead welcome',
              timing: 'afterSave',
              startsOn: 'create',
              condition: 'read',
              permissions: [],
              messages: [{ kind: 'email', name: 'Send welcome', limit: 'SingleEmail' }],
            },
          ],
          triggers: [],
        },
      ]),
    );

    await expect(main(argv('--object', 'Lead'))).rejects.toThrow(
      /^refused \(AUTOPILOT_EMAILS_EXCEEDED\): The target's automation would make TGT send about 30 single emails, 15 of 15 left today.*Nothing was written\./,
    );
    expect(create).not.toHaveBeenCalled();
    expect(readAutomation).toHaveBeenCalledWith('TGT', expect.arrayContaining(['Lead']));

    out.length = 0;
    await main(argv('--object', 'Lead', '--plan-only'));
    const printed = out.join('');
    expect(printed).toContain(
      '  emails: these records make TGT send about 30 single emails (1 per Lead, by Lead ' +
        'welcome), more than the 15 of 15 it has left today',
    );
    expect(printed).toContain(
      "a real run would be refused (AUTOPILOT_EMAILS_EXCEEDED): The target's automation would " +
        'make TGT send about 30 single emails',
    );
  });

  it('says the emails fit, and refuses nothing for them, when the target has them left', async () => {
    orgs(150, 15);
    readAutomation.mockResolvedValue(
      automationOf([
        {
          objectApiName: 'Lead',
          flows: [
            {
              apiName: 'Lead_Welcome',
              label: 'Lead welcome',
              timing: 'afterSave',
              startsOn: 'create',
              condition: 'read',
              permissions: [{ name: 'Skip_Welcome', bypass: true, held: true }],
              messages: [{ kind: 'email', name: 'Send welcome', limit: 'SingleEmail' }],
            },
          ],
          triggers: [],
        },
      ]),
    );

    await main(argv('--object', 'Lead', '--plan-only'));

    // A bypass the user holds keeps the flow quiet: nothing to count.
    const printed = out.join('');
    expect(printed).not.toContain('emails:');
    expect(printed).not.toContain('a real run would be refused');
  });

  it('ends a plan on what a real run would copy and the line that runs it, the plan’s without --plan-only', async () => {
    orgs(150);

    await main(argv('--object', 'Lead', '--plan-only'));

    const lines = out.join('').trimEnd().split('\n');
    expect(lines.at(-4)).toBe('Dry run: nothing was written to TGT.');
    // How long it took, right before, as a Sync's and a Seed's dry run say it.
    expect(out.join('')).toMatch(/\ndone in \d+ms\n+Dry run: nothing was written/);
    expect(lines.at(-3)).toMatch(/^Would copy \d+ records? in \d+ objects? \(.*Lead \d+.*\)\.$/);
    expect(lines.slice(-2)).toEqual([
      'A real run would go. To run it:',
      `  ${commandOf('autopilot')} --source SRC --target TGT --object Lead`,
    ]);
    expect(parseArgs(argv('--object', 'Lead'))).toEqual({
      ...parseArgs(argv('--object', 'Lead', '--plan-only')),
      planOnly: false,
    });
  });

  it('gives how long the plan took in --json, as the summary of a real run does', async () => {
    orgs(150);

    await main(argv('--object', 'Lead', '--plan-only', '--json'));

    expect(JSON.parse(out.join(''))).toMatchObject({
      planOnly: true,
      elapsedMs: expect.any(Number),
    });
    expect(out.join('')).not.toContain('done in');
  });

  it('gives no line to run when a real run would be refused, but each reason under its code', async () => {
    orgs(150);

    await main(argv('--object', 'Lead', '--max-total', '5', '--dry-run'));

    const lines = out.join('').trimEnd().split('\n');
    expect(lines.at(-2)).toBe('A real run would be refused, 1 reason:');
    expect(lines.at(-1)).toMatch(/^ {2}MAX_TOTAL_EXCEEDED: The run would write 30 records/);
    expect(out.join('')).not.toContain('To run it');
  });
});

describe('sandforge-autopilot — a run Ctrl-C stops', () => {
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
    readAutomation.mockResolvedValue(automationOf([]));
  });

  afterEach(() => {
    process.exitCode = undefined;
    vi.restoreAllMocks();
  });

  it.each([[['--json']], [[]]])(
    'ends on the line that deletes what it created, with %j as without',
    async (flags) => {
      const { create } = orgs(150);
      create.mockImplementationOnce(async (records: unknown[]) => {
        process.emit('SIGINT');
        return records.map((_, i) => ({ id: `new-${i}`, success: true, errors: [] }));
      });

      await main(argv('--object', 'Lead', '--object', 'Obj004__c', ...flags));

      const said = err.join('').trimEnd().split('\n').filter(Boolean);
      expect(said.at(-3)).toContain('interrupted: the run stopped before it was through');
      expect(said.at(-2)).toContain('a stopped run is not taken up');
      expect(said.at(-1)).toMatch(
        /^to delete what the run created: .*sync.* --remove \S+sandforge-autopilot-\S+ --target TGT --preview/,
      );
      expect(process.exitCode).toBe(130);
    },
  );

  it('gives no line that deletes anything of a run that created no record', async () => {
    const { create } = orgs(150);
    create.mockImplementation(async (records: unknown[]) => {
      if (create.mock.calls.length === 1) process.emit('SIGINT');
      return records.map(() => ({ success: false, errors: [{ statusCode: 'X', message: 'no' }] }));
    });

    await main(argv('--object', 'Lead', '--object', 'Obj004__c'));

    expect(err.join('')).toContain('interrupted: the run stopped before it was through, 0 record');
    expect(err.join('')).not.toContain('to delete what the run created');
  });

  it('stops between two calls, says what it wrote, names the records it created, and exits 130', async () => {
    // Killed outright, a run printed nothing of the records it had created,
    // and nothing could take them back.
    // The whole run, for the calls it makes.
    const whole = orgs(150);
    await main(argv('--object', 'Lead', '--object', 'Obj004__c', '--json'));
    const calls = whole.create.mock.calls.length;
    out.length = 0;

    const { create } = orgs(150);
    create.mockImplementationOnce(async (records: unknown[]) => {
      process.emit('SIGINT');
      return records.map((_, i) => ({ id: `new-${i}`, success: true, errors: [] }));
    });

    await main(argv('--object', 'Lead', '--object', 'Obj004__c', '--json'));

    // The calls under way went through; none was sent after them.
    expect(calls).toBeGreaterThan(2);
    expect(create.mock.calls.length).toBeLessThan(calls);
    const sent = create.mock.calls
      .map((call) => (call[0] as unknown[]).length)
      .reduce((sum, rows) => sum + rows, 0);
    const printed = JSON.parse(out.join('')) as {
      interrupted?: boolean;
      result: {
        stopped?: boolean;
        totalSuccess: number;
        totalNotSent?: number;
        stoppedObjects?: string[];
      };
      created: Record<string, string[]>;
    };
    expect(printed.interrupted).toBe(true);
    // Cancelled, as Live Operations and the audit trail name a stopped run,
    // and as Sync's and a seed's summaries say it beside their status.
    expect(printed.result).toMatchObject({
      status: 'partial',
      stopped: true,
      cancelled: true,
      totalSuccess: sent,
    });
    expect(printed.result.stoppedObjects?.length).toBeGreaterThan(0);
    expect(Object.values(printed.created).flat()).toHaveLength(sent);
    expect(err.join('')).toContain(autopilotInterruptedLine(printed.result));
    expect(err.join('')).toContain(
      `interrupted: the run stopped before it was through, ${sent} record(s) written, ` +
        `${printed.result.totalNotSent} never sent, `,
    );
    expect(printed.result.totalNotSent).toBeGreaterThan(0);
    // Nothing takes it up: what a second run does is said above the line that deletes.
    expect(err.join('')).toMatch(
      new RegExp(
        `a stopped run is not taken up: run again, it copies the ${sent} record\\(s\\) it ` +
          'created a second time, unless they are deleted first\nto delete what the run created: ',
      ),
    );
    expect(process.exitCode).toBe(130);
    expect(process.listenerCount('SIGINT')).toBe(0);
  });
});

describe('sandforge-autopilot — what the command line refuses, and how a run ends', () => {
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
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit ${code}`);
    }) as never);
    readAutomation.mockReset();
    readAutomation.mockResolvedValue(automationOf([]));
  });

  afterEach(() => {
    process.exitCode = undefined;
    vi.restoreAllMocks();
  });

  it('refuses one alias given as source and target, exit 2, before either org is reached', async () => {
    orgs(150);
    vi.mocked(loadOrg).mockClear();

    await expect(
      main([
        'node',
        'sandforge-autopilot.ts',
        '--source',
        'DEV',
        '--target',
        'DEV',
        '--object',
        'Lead',
      ]),
    ).rejects.toThrow('exit 2');

    expect(err.join('')).toContain(
      '--source and --target both name DEV: Autopilot copies records from one org to another. ' +
        'Give --target the alias of another org.',
    );
    expect(loadOrg).not.toHaveBeenCalled();
  });

  it('refuses two aliases of one org, by its Organization Id, before the scan reads it, and writes nothing', async () => {
    const { source, create } = orgs(150);
    // Both sign in to the org whose Organization record the target answers
    // with, one of them by its 15-character id.
    vi.mocked(loadOrg).mockImplementation(async (alias) => ({
      alias,
      username: `${alias}@example.invalid`,
      accessToken: 'token',
      instanceUrl: 'https://example.invalid',
      orgId: alias === 'SRC' ? '00D000000000001' : '00D000000000001AAA',
    }));

    await expect(main(argv('--object', 'Lead'))).rejects.toThrow('exit 2');
    await expect(main(argv('--object', 'Lead', '--dry-run'))).rejects.toThrow('exit 2');
    // sf showed no id for the target: the id its Organization record answers
    // with tells it, before the scan.
    vi.mocked(loadOrg).mockImplementation(async (alias) => ({
      alias,
      username: `${alias}@example.invalid`,
      accessToken: 'token',
      instanceUrl: 'https://example.invalid',
      ...(alias === 'SRC' ? { orgId: '00D000000000001' } : {}),
    }));
    await expect(main(argv('--object', 'Lead'))).rejects.toThrow('exit 2');

    expect(create).not.toHaveBeenCalled();
    expect(source.total()).toBe(0);
    expect(err.join('').split('are the same org, by the Organization Id of each')).toHaveLength(4);
    expect(err.join('')).toContain(
      '--source SRC and --target TGT are the same org, by the Organization Id of each: ' +
        'Autopilot copies records from one org to another. Give --target the alias of another ' +
        'org. Nothing was read or written.',
    );
  });

  it('writes nothing to a production org, refused before the scan reads either org, and exits 1', async () => {
    // Nothing keeps what an Autopilot run creates, and its gate held it to
    // volumes alone: a CI alias left on a production org took the run.
    const { source, create } = orgs(150, 15, {
      IsSandbox: false,
      OrganizationType: 'Enterprise Edition',
    });

    await expect(main(argv('--object', 'Lead'))).rejects.toThrow('exit 1');

    expect(create).not.toHaveBeenCalled();
    expect(source.total()).toBe(0);
    expect(err.join('')).toContain(
      'TGT is a production org (its Organization record says IsSandbox false, edition ' +
        'Enterprise Edition): sandforge autopilot writes to sandboxes and Developer Edition ' +
        'orgs only. Nothing was written; --dry-run, which only reads, runs against it.',
    );
  });

  it('plans against a production org all the same with --dry-run, which the refusal names, as with --plan-only', async () => {
    for (const flag of ['--dry-run', '--plan-only']) {
      const { create } = orgs(150, 15, {
        IsSandbox: false,
        OrganizationType: 'Enterprise Edition',
      });
      out.length = 0;

      await main(argv('--object', 'Lead', flag));

      expect(out.join('')).toContain('plan: ');
      // A real run is refused there: it gave the command to run, and exit 0.
      const said = out.join('');
      expect(said).toContain(
        'a real run would be refused (PRODUCTION_TARGET): TGT is a production org',
      );
      expect(said).not.toContain('A real run would go');
      expect(process.exitCode).toBe(1);
      expect(create).not.toHaveBeenCalled();
    }
    out.length = 0;
    await main(argv('--object', 'Lead', '--dry-run', '--json'));
    const answer = JSON.parse(out.join(''));
    expect(answer.wouldBeRefusedCodes).toEqual(['PRODUCTION_TARGET']);
    expect(answer.writeGate.refusalCodes).toEqual(['PRODUCTION_TARGET']);
  });

  it('refuses a dry run, as its real run, against an org that will not say what it is, exit 1, or that is the source under another alias, exit 2', async () => {
    const { source } = orgs(150);
    const targetConn = makeConn({ alias: 'TGT' } as never);
    vi.mocked(targetConn).query = (async () => {
      throw new Error('socket hang up');
    }) as never;

    await expect(main(argv('--object', 'Lead', '--dry-run', '--json'))).rejects.toThrow('exit 1');
    expect(err.join('')).toContain('refused (ORG_UNTYPED): TGT did not answer (socket hang up)');
    expect(JSON.parse(out.join(''))).toMatchObject({
      tool: 'sandforge-autopilot',
      dryRun: true,
      refused: { code: 'ORG_UNTYPED' },
    });
    expect(source.total()).toBe(0);

    orgs(150);
    vi.mocked(loadOrg).mockImplementation(async (alias) => ({
      alias,
      username: `${alias}@example.invalid`,
      accessToken: 'token',
      instanceUrl: 'https://example.invalid',
      ...(alias === 'SRC' ? { orgId: TARGET_ID } : {}),
    }));
    await expect(main(argv('--object', 'Lead', '--dry-run'))).rejects.toThrow('exit 2');
  });

  it('refuses --plan-only=true, which it dropped and ran for real, before any org is reached', () => {
    orgs(150);
    vi.mocked(loadOrg).mockClear();

    expect(() => parseArgs(argv('--object', 'Lead', '--plan-only=true'))).toThrow('exit 2');
    expect(() => parseArgs(argv('--object', 'Lead', '--planonly'))).toThrow('exit 2');
    expect(err.join('')).toContain('"--plan-only=true" is not read');
    expect(err.join('')).toContain('"--planonly" is not a flag this command reads');
    expect(loadOrg).not.toHaveBeenCalled();
  });

  it('exits 1 when the target refused every record, and 3 for a partial run with --fail-on-partial', async () => {
    // Every record refused, the run exited 0 as one that wrote them all.
    const refused = orgs(150);
    refused.create.mockImplementation(async (records: unknown[]) =>
      records.map(() => ({ success: false, errors: [{ statusCode: 'X', message: 'no' }] })),
    );
    await main(argv('--object', 'Lead', '--json'));
    expect(process.exitCode).toBe(1);

    process.exitCode = undefined;
    let calls = 0;
    const partly = vi.fn(async (records: unknown[]) =>
      records.map((_, i) =>
        calls++ === 0
          ? { success: false, errors: [{ statusCode: 'X', message: 'no' }] }
          : { id: `new-${i}`, success: true, errors: [] },
      ),
    );
    orgs(150).create.mockImplementation(partly);
    await main(argv('--object', 'Lead', '--json'));
    expect(process.exitCode).toBeUndefined();
    calls = 0;
    orgs(150).create.mockImplementation(partly);
    await main(argv('--object', 'Lead', '--json', '--fail-on-partial'));
    expect(process.exitCode).toBe(3);
  });

  it('ends as its work did when the stop comes as its last records go in: exit 0', async () => {
    // Every record in, it ended on 143, and named no object it had cut short.
    const { create } = orgs(150);
    create.mockImplementationOnce(async (records: unknown[]) => {
      process.emit('SIGTERM');
      return records.map((_, i) => ({ id: `new-${i}`, success: true, errors: [] }));
    });

    await main(argv('--object', 'Lead', '--json'));

    expect(create).toHaveBeenCalledTimes(1);
    const printed = JSON.parse(out.join('')) as Record<string, unknown>;
    expect(printed).not.toHaveProperty('interrupted');
    expect(printed['result']).toMatchObject({ status: 'success', totalSuccess: 30 });
    expect(printed['result']).not.toHaveProperty('stopped');
    expect(err.join('')).toContain(
      'the stop cut nothing of the run short: it ends as it would have without it\n',
    );
    expect(process.exitCode ?? 0).toBe(0);
    expect(process.listenerCount('SIGTERM')).toBe(0);
  });

  it('stops at a SIGTERM, as Jenkins sends on abort or timeout, as at Ctrl-C, and exits 143', async () => {
    const { create } = orgs(150);
    create.mockImplementationOnce(async (records: unknown[]) => {
      process.emit('SIGTERM');
      return records.map((_, i) => ({ id: `new-${i}`, success: true, errors: [] }));
    });

    await main(argv('--object', 'Lead', '--object', 'Obj004__c', '--json'));

    const printed = JSON.parse(out.join('')) as {
      interrupted?: boolean;
      created: Record<string, string[]>;
    };
    expect(printed.interrupted).toBe(true);
    expect(Object.values(printed.created).flat().length).toBeGreaterThan(0);
    // A CI job cancelled, or a closed terminal: nobody is there to press Ctrl-C.
    expect(err.join('')).toContain(
      'interrupted: the run stops after the call under way, and says what it wrote ' +
        '(a second signal ends it at once)\n',
    );
    expect(err.join('')).not.toContain('Ctrl-C again');
    expect(process.exitCode).toBe(143);
    expect(process.listenerCount('SIGTERM')).toBe(0);
    expect(process.listenerCount('SIGINT')).toBe(0);
  });
});

describe('the lookups a plan says a table cut short leaves empty', () => {
  const refusal = {
    statusCode: 'PARENT_OUTSIDE_RUN',
    fields: ['AccountId'],
    count: 5,
    message: 'the Account record its AccountId names is not among the first 5 …',
  };

  it('says up to how many records keep each lookup empty: those it writes, of those it copies', () => {
    // The plan counts the records it copies; a record held back or refused
    // keeps nothing empty, and the run said 3 where the plan said x5.
    expect(lookupsOutsideRunLines(new Map([['Opportunity', [refusal]]]), [])).toEqual([
      'lookups the run leaves empty, the record they name past the first records by Id it ' +
        'copies of a table cut short (1 object(s)):',
      `  Opportunity  PARENT_OUTSIDE_RUN [AccountId] up to 5: ${refusal.message}`,
    ]);
  });

  it('says whose lookups a read that did not finish leaves untold: of the object, at its records, or both', () => {
    const lines = lookupsOutsideRunLines(new Map(), [
      { objectApiName: 'Opportunity', why: 'INVALID_TYPE', untold: 'ownLookups' },
      { objectApiName: 'Account', why: 'INVALID_TYPE', untold: 'lookupsAtIt' },
      {
        objectApiName: 'Contact',
        why: 'the read stopped at 2 of the 5 records copied',
        untold: 'both',
      },
    ]);

    expect(lines.slice(1)).toEqual([
      '  not told: the lookups of Opportunity, whose read did not finish (INVALID_TYPE); the ' +
        'run says those it leaves empty, and the records the target refuses for want of one',
      '  not told: the lookups at Account records, whose read did not finish (INVALID_TYPE); ' +
        'the run says those it leaves empty, and the records the target refuses for want of one',
      '  not told: the lookups of Contact and those at its records, whose read did not finish ' +
        '(the read stopped at 2 of the 5 records copied); the run says those it leaves empty, ' +
        'and the records the target refuses for want of one',
    ]);
  });
});

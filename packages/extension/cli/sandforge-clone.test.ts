import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Connection, DescribeSObjectResult } from 'jsforce';
import { noFieldClassified } from '../src/test/noFieldClassified.js';

vi.mock('../src/core/connection/sfRun.js', () => ({ askSf: vi.fn() }));
// The sessions stay the real ones unless a test gives the orgs it runs against.
vi.mock('./sfSession.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./sfSession.js')>();
  return { ...actual, loadOrg: vi.fn(actual.loadOrg), makeConn: vi.fn(actual.makeConn) };
});

import { askSf } from '../src/core/connection/sfRun.js';
import { loadOrg, makeConn } from './sfSession.js';
import { selectRows, type FakeRow } from '../src/test/fakeSoql.js';
import { READ_AS_SOQL } from '../src/core/metadata/readAs.js';
import {
  adaptDescribe,
  contactPointLines,
  describeObjectInfo,
  describeOnce,
  dryRunAdminChanges,
  executeOptions,
  failedOutright,
  graphCounts,
  graphLine,
  jsonResult,
  listedObjects,
  loadRecordTypes,
  main,
  parseArgs,
  summaryLines,
  objectOutcomeLine,
  objectOutcomePrinter,
  simulationGapLines,
  decisionLines,
} from './sandforge-clone';
import type { ExecutionSummary, ForgeProgressEvent } from '../src/modules/forge/ForgeExecutor.js';
import { shortTextsLine } from '../src/modules/forge/ForgeAnonymizer.js';
import { waitingForTheTarget } from '../src/modules/forge/unreachedCalls.js';
import type { ForgeGap, ForgeGraph, ForgeGraphNode } from '@sandforge/shared';

const mockAskSf = vi.mocked(askSf);

/** Thrown in place of `process.exit` so a test can read the code it was given. */
class ExitCalled extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${String(code)})`);
  }
}

/** A valid invocation, with `extra` flags appended. */
function argv(...extra: string[]): string[] {
  return [
    'node',
    'sandforge-clone.ts',
    '--record',
    '001000000000001AAA',
    '--source',
    'SRC',
    '--target',
    'TGT',
    ...extra,
  ];
}

/** Run the CLI and return the exit code it stopped on, or the error it threw. */
async function run(args: string[]): Promise<number | undefined | Error> {
  try {
    await main(args);
    return undefined;
  } catch (err: unknown) {
    if (err instanceof ExitCalled) return err.code;
    return err as Error;
  }
}

/**
 * Every flag reaches the orgs through the same ForgeConfig the wizard sends,
 * but the CLI built it from argv without the schema: `--depth deep` was cast
 * into the union, and a malformed record ID or excluded field name went on to
 * authenticate both orgs before anything refused it. A bad flag now exits 2
 * before `sf org display` runs.
 */
describe('sandforge-clone flag validation', () => {
  let stderr: string;

  beforeEach(() => {
    vi.clearAllMocks();
    stderr = '';
    vi.spyOn(process, 'exit').mockImplementation((code?: string | number | null) => {
      throw new ExitCalled(typeof code === 'number' ? code : undefined);
    });
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
      stderr += String(chunk);
      return true;
    });
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    // A valid invocation stops as it looks its orgs up.
    mockAskSf.mockImplementation(() => {
      throw new Error('sf org display reached');
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    ['a malformed --record', argv().map((a) => (a === '001000000000001AAA' ? 'not-an-id' : a))],
    ['an unknown --depth', argv('--depth', 'deep')],
    ['a --custom-depth that is not a number', argv('--custom-depth', 'five')],
    ['a --custom-depth above the maximum', argv('--custom-depth', '50')],
    ['a --max that is not a number', argv('--max', 'lots')],
    ['an --exclude object name that is not an API name', argv('--exclude', 'Acc ount.Name')],
    ['an --exclude field name that is not an API name', argv('--exclude', 'Account.Bad-Field')],
    ['an --exclude-object that is not an API name', argv('--exclude-object', 'Price book')],
    ['a --filter object name that is not an API name', argv('--filter', "Ca$e=Status = 'Open'")],
    ['--files-as-is without --files', argv('--files-as-is')],
    ['--max-file-size without --files', argv('--max-file-size', '5')],
    ['a --max-file-size one call cannot carry', argv('--files', '--max-file-size', '36')],
    ['a --max-file-size that is not a size', argv('--files', '--max-file-size', 'big')],
    ['--include-changed, which goes with --remove', argv('--include-changed')],
    ['a --max-total that is not a number', argv('--max-total', 'lots')],
    ['a --max-total of no record', argv('--max-total', '0')],
    ['a --max-total that is not a whole number', argv('--max-total', '2.5')],
    ['a --max-records-per-object of no record', argv('--max-records-per-object', '0')],
    [
      'a --max-records-per-object past what a read may hold',
      argv('--max-records-per-object', '1000001'),
    ],
    ['a --max-records-per-object that is not a number', argv('--max-records-per-object', 'all')],
  ])('exits 2 on %s before any org is loaded', async (_label, args) => {
    expect(await run(args)).toBe(2);
    expect(mockAskSf).not.toHaveBeenCalled();
    expect(stderr).not.toBe('');
  });

  it.each([
    [
      '--filter',
      "Case=Status = 'Open'",
      'Case=CreatedDate = LAST_N_DAYS:30',
      '--filter names Case twice: join the two conditions with AND, in one --filter.',
    ],
    [
      '--map',
      'Account.Region__c=Region__pc',
      'Account.Region__c=Zone__c',
      '--map renames Account.Region__c twice: give the one field it is written to.',
    ],
    [
      '--owner-map',
      '005000000000001AAA=005000000000002AAA',
      '005000000000001=005000000000003AAA',
      '--owner-map gives the records of 005000000000001 to two users: give one of them.',
    ],
  ])(
    'refuses a %s that gives one key two values, of which the last alone was kept',
    async (flag, first, second, said) => {
      expect(await run(argv(flag, first, flag, second))).toBe(2);
      expect(stderr).toBe(`${said}\n`);
      // The same one twice is one value.
      expect(await run(argv(flag, first, flag, first))).toBeInstanceOf(Error);
    },
  );

  it('runs two conditions on one object joined with AND, as the refusal of two --filter says', () => {
    const joined = "Status = 'Open' AND CreatedDate = LAST_N_DAYS:30";

    expect(parseArgs(argv('--filter', `Case=${joined}`)).objectSoqlFilters).toEqual({
      Case: joined,
    });
  });

  it('refuses --depth all given a record, which a clone of the whole org starts from none of, before any org is loaded', async () => {
    expect(await run(argv('--depth', 'all'))).toBe(2);

    expect(mockAskSf).not.toHaveBeenCalled();
    expect(stderr).toBe(
      '--depth all clones the whole org, and does not go with --record: it starts from no record.\n',
    );
    // A word no depth is stays refused as the schema of a walk refuses it.
    stderr = '';
    expect(await run(argv('--depth', 'deep'))).toBe(2);
    expect(stderr).toBe(
      'Invalid --depth: Invalid option: expected one of "direct"|"full"|"custom"\n',
    );
  });

  it.each([
    [['--max', ''], '--max takes a whole number of records, 1 or more.'],
    [['--max-nodes', ''], '--max-nodes takes a whole number of objects, 1 or more.'],
    [
      ['--depth', 'custom', '--custom-depth', ''],
      '--custom-depth takes a whole number of levels, 1 or more.',
    ],
  ])(
    'refuses %j, an unset variable of a pipeline, rather than read no cap',
    async (flags, said) => {
      expect(await run(argv(...flags))).toBe(2);
      expect(stderr).toBe(`${said}\n`);
    },
  );

  it('refuses --files with --anonymize until the files are accepted as they are', async () => {
    expect(await run(argv('--anonymize', '--files'))).toBe(2);

    expect(mockAskSf).not.toHaveBeenCalled();
    expect(stderr).toContain('--files-as-is');
    expect(stderr).toContain('copied as they are');
  });

  it('reaches the org lookup when the files are accepted as they are', async () => {
    const result = await run(
      argv('--anonymize', '--files', '--files-as-is', '--max-file-size', '20'),
    );

    expect((result as Error).message).toContain('sf org display reached');
  });

  it('takes --accept-automation and --max-total, and caps a run at 10 000 records unless told', () => {
    expect(parseArgs(argv())).toMatchObject({ acceptAutomation: false, maxTotal: 10_000 });
    expect(parseArgs(argv('--accept-automation', '--max-total', '25'))).toMatchObject({
      acceptAutomation: true,
      maxTotal: 25,
    });
  });

  it('reads 50 000 records of one object at most unless told, and passes the number to the run', () => {
    const graph = {
      nodes: [],
      edges: [],
      totalRecords: 0,
      estimatedSizeMB: 0,
      estimatedDurationSeconds: 0,
    };
    expect(parseArgs(argv())).toMatchObject({ readCeiling: 50_000 });
    expect(parseArgs(argv()).pageSize).toBeUndefined();
    const args = parseArgs(argv('--max-records-per-object', '200000'));
    expect(args.readCeiling).toBe(200_000);
    expect(executeOptions(args, graph, []).stream).toEqual({ ceiling: 200_000 });
  });

  it('reads in pages of the size the diagnostic gives, and refuses one that is no size', async () => {
    const args = parseArgs(argv(), { SANDFORGE_FORGE_PAGE_SIZE: '50' });
    expect(args.pageSize).toBe(50);
    expect(
      executeOptions(
        args,
        { nodes: [], edges: [], totalRecords: 0, estimatedSizeMB: 0, estimatedDurationSeconds: 0 },
        [],
      ).stream,
    ).toEqual({ ceiling: 50_000, pageSize: 50 });
    const exit = vi.spyOn(process, 'exit').mockImplementation((code) => {
      throw new Error(`exit ${String(code)}`);
    });
    try {
      expect(() => parseArgs(argv(), { SANDFORGE_FORGE_PAGE_SIZE: 'big' })).toThrow('exit 2');
    } finally {
      exit.mockRestore();
    }
  });

  it('reaches the org lookup when every flag is valid', async () => {
    const result = await run(
      argv(
        '--depth',
        'full',
        '--max',
        '50',
        '--exclude',
        'Account.Description',
        '--owner-map',
        '005000000000001AAA=005000000000002AAA',
      ),
    );

    expect(result).toBeInstanceOf(Error);
    expect((result as Error).message).toContain('sf org display reached');
    // The display of each of its two orgs, asked at once, and nothing past it.
    expect(mockAskSf).toHaveBeenCalledTimes(2);
  });
});

/** Lines that call the script by a bare command name, which no install provides. */
const BARE_COMMAND_LINE = /^\s*(?:\*\s*)?sandforge-(clone|cleanup) --/;

describe('sandforge-clone usage text', () => {
  let stdout: string;

  beforeEach(() => {
    stdout = '';
    vi.spyOn(process, 'exit').mockImplementation((code?: string | number | null) => {
      throw new ExitCalled(typeof code === 'number' ? code : undefined);
    });
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      stdout += String(chunk);
      return true;
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('shows the command the script is really run with', async () => {
    expect(await run(['node', 'sandforge-clone.ts', '--help'])).toBe(0);

    expect(stdout).toContain('pnpm exec tsx packages/extension/cli/sandforge-clone.ts');
    expect(stdout).toContain('pnpm build:shared');
    expect(stdout.split('\n').filter((line) => BARE_COMMAND_LINE.test(line))).toEqual([]);
  });

  it('names the flag that keeps emails and phone numbers as read, and what it risks', async () => {
    expect(await run(['node', 'sandforge-clone.ts', '--help'])).toBe(0);

    expect(stdout).toMatch(/--keep-contact-points\s+write emails and phone numbers as read/);
    expect(stdout).toContain('under .invalid');
    expect(stdout).toContain('may reach the');
  });

  it('names under exit 1 the refusals of a run that asks a day’s requests, its emails or a checkpoint', async () => {
    expect(await run(['node', 'sandforge-clone.ts', '--help'])).toBe(0);

    const one = /\n {2}1 {2}([\s\S]*?)\n {2}2 {2}/.exec(stdout)?.[1].replace(/\s+/g, ' ');
    expect(one).toContain('more API requests than it has left today');
    expect(one).toContain('more emails than it has left today');
    expect(one).toContain('(EMAILS_NOT_ACCEPTED)');
    expect(one).toContain('the checkpoint asked first was refused or could not be taken');
    expect(one).toContain('(CHECKPOINT_REFUSED)');
  });

  it('says a sample weighs what it copies whole and the roots it sets aside against the room the target has, not what the sample may take', async () => {
    expect(await run(['node', 'sandforge-clone.ts', '--help'])).toBe(0);

    const fit = /\n {2}--fit share([\s\S]*?)\n {2}--fit-within/
      .exec(stdout)?.[1]
      .replace(/\s+/g, ' ');
    expect(fit).toContain(
      'Small parents and the price catalog go whole while they fit a quarter of the room the ' +
        'target has, 80 % of what it has left once half a MB is off, whatever --fit-within and ' +
        '--max-total ask',
    );
    expect(fit).toContain(
      'a root that would bring in more than a tenth of that room by itself is set aside and named',
    );
    expect(fit).not.toContain('a quarter of that,');
  });

  it('says the summary counts the owners of a run that reads its records, and that a dry run of the whole org counts none', async () => {
    // A dry run of --depth all stops at the write gate once the source is
    // counted, and reads no record: the help promised its summary counted
    // the owners kept and given, and it said nothing of them.
    expect(await run(['node', 'sandforge-clone.ts', '--help'])).toBe(0);

    const owners = /\n {2}--owners <same\|me>([\s\S]*?)\n {2}--filter/
      .exec(stdout)?.[1]
      .replace(/\s+/g, ' ');
    expect(owners).toContain(
      'The summary counts them: owners kept, and given to the user the clone writes as, with ' +
        'why; a dry run of --depth all reads no record, and counts none.',
    );
  });

  it('names no bare command anywhere in the script source', () => {
    // The script reads its command line, removes and sweeps in modules of its
    // own: what they print is the script's as much as what it prints itself.
    const files = [
      'sandforge-clone.ts',
      join('clone', 'args.ts'),
      join('clone', 'remove.ts'),
      join('removal', 'sweepCli.ts'),
    ];
    const bare = files.flatMap((file) =>
      readFileSync(join(__dirname, file), 'utf8')
        .split('\n')
        .filter((line) => BARE_COMMAND_LINE.test(line))
        .map((line) => `${file}: ${line.trim()}`),
    );
    expect(bare).toEqual([]);
  });
});

describe('sandforge-clone record type mapping', () => {
  const recordType = (Id: string, SobjectType: string) => ({
    Id,
    Name: 'Business',
    DeveloperName: 'Business',
    SobjectType,
  });
  const orgReturning = (
    records: Array<ReturnType<typeof recordType> & { NamespacePrefix?: string | null }>,
  ): Connection => ({ query: vi.fn().mockResolvedValue({ records }) }) as unknown as Connection;

  it('maps a record type to the one of the same object when two objects share a DeveloperName', async () => {
    const source = orgReturning([
      recordType('012000000000SRCACC', 'Account'),
      recordType('012000000000SRCCON', 'Contact'),
    ]);
    // The Account row comes last, so a match on DeveloperName alone would
    // hand the Contact record type the Account one.
    const target = orgReturning([
      recordType('012000000000TGTCON', 'Contact'),
      recordType('012000000000TGTACC', 'Account'),
    ]);

    const mappings = await loadRecordTypes(source, target);

    expect(mappings.find((m) => m.sourceId === '012000000000SRCCON')?.targetId).toBe(
      '012000000000TGTCON',
    );
    expect(mappings.find((m) => m.sourceId === '012000000000SRCACC')?.targetId).toBe(
      '012000000000TGTACC',
    );
  });

  it('matches the record types of every page each org answers with, not those of the first alone', async () => {
    // A query answers with 2 000 records at most and a cursor to the rest: a
    // record type past the first page went unmatched, and the records of it
    // kept the source's Id, which the target refuses.
    const NEXT = '/services/data/v66.0/query/01g000000000001-2000';
    const onTwoPages = (first: string, second: string) => ({
      query: vi.fn().mockResolvedValue({
        records: [recordType(first, 'Account')],
        done: false,
        nextRecordsUrl: NEXT,
      }),
      queryMore: vi
        .fn()
        .mockResolvedValue({ records: [recordType(second, 'Contact')], done: true }),
    });
    const source = onTwoPages('012000000000SRCACC', '012000000000SRCCON');
    const target = onTwoPages('012000000000TGTACC', '012000000000TGTCON');

    const mappings = await loadRecordTypes(
      source as unknown as Connection,
      target as unknown as Connection,
    );

    expect(mappings.find((m) => m.sourceId === '012000000000SRCCON')?.targetId).toBe(
      '012000000000TGTCON',
    );
    expect(mappings.find((m) => m.sourceId === '012000000000SRCACC')?.targetId).toBe(
      '012000000000TGTACC',
    );
    expect(source.queryMore).toHaveBeenCalledWith(NEXT);
    expect(target.queryMore).toHaveBeenCalledWith(NEXT);
  });

  it('maps a package’s record type to the same package’s, and warns of one the target holds only as the org’s own', async () => {
    const namespaced = (Id: string, NamespacePrefix: string | null) => ({
      ...recordType(Id, 'Account'),
      NamespacePrefix,
    });
    const asked = vi.fn().mockResolvedValue({
      records: [namespaced('012000000000SRCOWN', null), namespaced('012000000000SRCPKG', 'ns')],
    });
    const source = { query: asked } as unknown as Connection;
    const both = orgReturning([
      namespaced('012000000000TGTPKG', 'ns'),
      namespaced('012000000000TGTOWN', null),
    ]);
    const ownOnly = orgReturning([namespaced('012000000000TGTOWN', null)]);
    const warnings: string[] = [];

    const mapped = await loadRecordTypes(source, both, (line) => warnings.push(line));
    const unmatched = await loadRecordTypes(source, ownOnly, (line) => warnings.push(line));

    expect(asked).toHaveBeenCalledWith(expect.stringContaining('NamespacePrefix'));
    expect(mapped).toEqual([
      { sourceId: '012000000000SRCOWN', targetId: '012000000000TGTOWN', developerName: 'Business' },
      {
        sourceId: '012000000000SRCPKG',
        targetId: '012000000000TGTPKG',
        developerName: 'ns__Business',
      },
    ]);
    expect(unmatched).toEqual([
      { sourceId: '012000000000SRCOWN', targetId: '012000000000TGTOWN', developerName: 'Business' },
    ]);
    expect(warnings).toEqual([
      'Account: record type ns__Business, of package ns, is not mapped to Business in the ' +
        'target org: a record type is matched to one of the same namespace only. Its records ' +
        'keep the source Id unless the target gets ns__Business, or a decision maps it.',
    ]);
  });
});

describe('sandforge-clone target object info', () => {
  it('reads the key prefix and the record types from the describe jsforce already cached', async () => {
    const describeCached = vi.fn().mockResolvedValue({
      name: 'Account',
      keyPrefix: '001',
      recordTypeInfos: [
        {
          active: true,
          available: false,
          defaultRecordTypeMapping: false,
          developerName: 'Partner',
          master: false,
          name: 'Partner',
          recordTypeId: '012Fk00000RtDeFIAV',
          urls: {},
        },
      ],
    });
    const describe = vi.fn();
    const conn = { describe$: describeCached, describe } as unknown as Connection;

    const info = await describeObjectInfo(conn, 'Account');

    expect(info.keyPrefix).toBe('001');
    expect(info.recordTypes.map((r) => [r.developerName, r.available])).toEqual([
      ['Partner', false],
    ]);
    expect(describeCached).toHaveBeenCalledWith('Account');
    expect(describe).not.toHaveBeenCalled();
  });

  it('says whether the org follows the object in a feed, and nothing when the describe does not', async () => {
    const told = async (meta: object) =>
      describeObjectInfo(
        { describe$: async () => ({ recordTypeInfos: [], ...meta }) } as unknown as Connection,
        'Case',
      );

    expect((await told({ feedEnabled: true })).feedEnabled).toBe(true);
    expect((await told({ feedEnabled: false })).feedEnabled).toBe(false);
    expect('feedEnabled' in (await told({}))).toBe(false);
  });

  it('asks the org again when told, rather than the describe jsforce cached before a lease assigned a set', async () => {
    const describeCached = vi.fn().mockResolvedValue({ name: 'Account', recordTypeInfos: [] });
    const describeAgain = vi.fn().mockResolvedValue({
      name: 'Account',
      keyPrefix: '001',
      recordTypeInfos: [
        {
          active: true,
          available: true,
          defaultRecordTypeMapping: false,
          developerName: 'Partner',
          master: false,
          name: 'Partner',
          recordTypeId: '012Fk00000RtDeFIAV',
          urls: {},
        },
      ],
    });
    const conn = {
      describe$: describeCached,
      sobject: (name: string) => ({ describe: () => describeAgain(name) }),
    } as unknown as Connection;

    const info = await describeObjectInfo(conn, 'Account', true);

    expect(info.recordTypes.map((r) => [r.developerName, r.available])).toEqual([
      ['Partner', true],
    ]);
    expect(describeAgain).toHaveBeenCalledWith('Account');
    expect(describeCached).not.toHaveBeenCalled();
  });
});

describe('sandforge-clone summary', () => {
  const summary = (overrides: Partial<ExecutionSummary>): ExecutionSummary => ({
    successCount: 4,
    updatedCount: 0,
    linkedCount: 0,
    wouldInsertCount: 0,
    failedCount: 0,
    skippedCount: 0,
    remapCount: 4,
    errors: [],
    truncatedObjects: [],
    remapTable: {},
    existingRecords: [],
    existingSourceIds: [],
    updatedSourceIds: [],
    remapByObject: [],
    createdByObject: [],
    readByObject: [],
    failedReads: [],
    ...overrides,
  });

  it('counts the records the target already held apart from the created and the failed ones', () => {
    const lines = summaryLines(
      summary({
        successCount: 4,
        linkedCount: 2,
        failedCount: 1,
        existingRecords: [
          { objectApiName: 'Account', linked: 2, unidentified: 0 },
          { objectApiName: 'AccountContactRelation', linked: 0, unidentified: 1 },
        ],
      }),
    );

    expect(lines.slice(0, 3)).toEqual([
      'success: 4',
      'linked:  2 (already in the target, not created)',
      'failed:  1',
    ]);
    expect(lines).toContain('  Account  2 linked');
    expect(lines).toContain(
      '  AccountContactRelation  0 linked, 1 not identified — their children lost the link',
    );
  });

  it('says apart what the platform wrote with a record the run created, which was in the target no more than that record', () => {
    // Played for real: "linked: 2 (already in the target, not created)" of
    // the owner's member and Revenue split the platform wrote with the
    // opportunity the run created.
    const ran = summary({
      successCount: 3,
      linkedCount: 4,
      writtenByThePlatform: [
        { objectApiName: 'OpportunityTeamMember', rows: 1 },
        { objectApiName: 'OpportunitySplit', rows: 1 },
        { objectApiName: 'Contact', rows: 1 },
      ],
    });

    expect(summaryLines(ran)[1]).toBe(
      'linked:  4 (1 already in the target, not created; ' +
        '2 written by the platform with their opportunity, for its owner; ' +
        '1 written by the platform with their person account)',
    );
    expect(
      summaryLines(
        summary({ linkedCount: 1, writtenByThePlatform: [{ objectApiName: 'Task', rows: 1 }] }),
      )[1],
    ).toBe('linked:  1 (1 written by the platform with their email)');
    // A dry run wrote nothing, nor did the platform: said in the conditional.
    expect(summaryLines(ran, true)[1]).toBe(
      'linked:  4 (1 already in the target, not created; ' +
        '2 would be written by the platform with their opportunity, for its owner; ' +
        '1 would be written by the platform with their person account)',
    );
    // The count a pipeline reads is the same; what of it the platform wrote is beside it.
    expect(jsonResult(ran)).toMatchObject({
      linkedCount: 4,
      writtenByThePlatform: [
        { objectApiName: 'OpportunityTeamMember', rows: 1 },
        { objectApiName: 'OpportunitySplit', rows: 1 },
        { objectApiName: 'Contact', rows: 1 },
      ],
    });
    expect(jsonResult(summary({ linkedCount: 2 }))).not.toHaveProperty('writtenByThePlatform');
  });

  it('says apart the records linked to a record the run created itself, in the line, its object and the JSON', () => {
    // Run for real on a whole org: "linked: 13 (already in the target, not
    // created)" of ten accounts linked to the accounts the run had just
    // written for the first of their pair, and three the target did hold.
    const ran = summary({
      successCount: 28,
      linkedCount: 13,
      linkedToCreatedCount: 10,
      existingRecords: [
        { objectApiName: 'Account', linked: 13, linkedToCreated: 10, unidentified: 0 },
      ],
    });

    const lines = summaryLines(ran);
    expect(lines[1]).toBe(
      'linked:  13 (3 already in the target, not created; ' +
        '10 to records the run created, the target refusing them as copies of those)',
    );
    expect(lines).toContain(
      '  Account  3 linked, 10 linked to records the run created (refused as copies of those)',
    );
    expect(jsonResult(ran)).toMatchObject({
      linkedCount: 13,
      linkedToCreatedCount: 10,
      existingRecords: [{ objectApiName: 'Account', linked: 13, linkedToCreated: 10 }],
    });
    expect(jsonResult(summary({ linkedCount: 2 }))).not.toHaveProperty('linkedToCreatedCount');
  });

  it('says in the conditional, of a dry run, the records it would link to a record the run would create', () => {
    // A dry run creates nothing and the target refuses it nothing: "to
    // records the run created, the target refusing them" said both had.
    const simulated = summary({
      successCount: 0,
      wouldInsertCount: 1,
      linkedCount: 2,
      linkedToCreatedCount: 1,
      existingRecords: [
        { objectApiName: 'Order__c', linked: 2, linkedToCreated: 1, unidentified: 0 },
      ],
    });

    const lines = summaryLines(simulated, true);
    expect(lines).toContain(
      'linked:  2 (1 already in the target, not created; ' +
        '1 to records the run would create: the target would refuse them as copies of those)',
    );
    expect(lines).toContain(
      '  Order__c  1 linked, 1 linked to records the run would create (the target would refuse ' +
        'them as copies of those)',
    );
  });

  it('counts the records an upsert matched by their external id as updated, not created', () => {
    const lines = summaryLines(summary({ successCount: 3, updatedCount: 2 }));

    expect(lines.slice(0, 3)).toEqual([
      'success: 3',
      'updated: 2 (matched by their external id, not created)',
      'linked:  0 (already in the target, not created)',
    ]);
  });

  it('counts what a dry run would insert under its own name, never as created', () => {
    const lines = summaryLines(summary({ successCount: 0, wouldInsertCount: 7 }));

    expect(lines.slice(0, 2)).toEqual([
      'success: 0',
      'would be inserted: 7 (dry run, nothing written)',
    ]);
    expect(jsonResult(summary({ successCount: 0, wouldInsertCount: 7 }))).toMatchObject({
      successCount: 0,
      wouldInsertCount: 7,
    });
  });

  it('says of the rows a dry run of --upsert counts that each goes in inserted or written over, under the same key of its JSON', () => {
    // It said "would be inserted" of rows the run then updated through their
    // external id: the dry run asks the target nothing of the values.
    const dry = summary({ successCount: 0, wouldInsertCount: 7, wouldUpsertCount: 7 });

    expect(summaryLines(dry, true).slice(0, 2)).toEqual([
      'success: 0',
      'would be upserted (inserted, or updated where the target holds the value): 7 (dry run, ' +
        'nothing written)',
    ]);
    expect(jsonResult(dry)).toMatchObject({ wouldInsertCount: 7, wouldUpsertCount: 7 });
    expect(jsonResult(summary({ wouldInsertCount: 7 }))).not.toHaveProperty('wouldUpsertCount');
  });

  it('lists what a dry run found the target would refuse or change, a line a gap, never a record value', () => {
    const gaps: ForgeGap[] = [
      {
        id: 'value_too_long|Case|Subject||',
        kind: 'value_too_long' as const,
        severity: 'blocking' as const,
        source: 'simulation' as const,
        objectApiName: 'Case',
        field: 'Subject',
        rows: 2,
        detail: { length: 80, longest: 112 },
        decisions: ['truncate' as const],
      },
      {
        id: 'picklist_value_refused|Case|Origin|Support|Fax',
        kind: 'picklist_value_refused' as const,
        severity: 'warning' as const,
        source: 'simulation' as const,
        objectApiName: 'Case',
        field: 'Origin',
        recordType: 'Support',
        value: 'Fax',
        rows: 1,
        detail: { replacement: 'Phone', ignored: true },
        decisions: ['map_value' as const],
      },
    ];
    const dry = summary({ successCount: 0, wouldInsertCount: 3, dryRun: true, gaps });

    expect(simulationGapLines(gaps)).toEqual([
      'gaps the target holds against the rows (2, dry run):',
      '  [blocking] Case.Subject  value_too_long: 2 record(s) (longest 112 of 80 characters)',
      '  [warning] Case.Origin  picklist_value_refused "Fax" (record type Support): 1 record(s) ' +
        '(written as "Phone"; ignored)',
    ]);
    expect(summaryLines(dry, true)).toEqual(expect.arrayContaining(simulationGapLines(gaps)));
    expect(simulationGapLines([])).toEqual([
      'gaps: none found (dry run: nothing the target would refuse or change)',
    ]);
    expect(jsonResult(dry).gaps).toEqual(gaps);
    expect(jsonResult(summary({}))).not.toHaveProperty('gaps');
  });

  it('says a unique value the target holds is linked by a real run, as the dry run counts it', () => {
    expect(
      simulationGapLines([
        {
          id: 'unique_value_collision|Account|Ext_Id__c||',
          kind: 'unique_value_collision',
          severity: 'warning',
          source: 'simulation',
          objectApiName: 'Account',
          field: 'Ext_Id__c',
          rows: 1,
          detail: { colliding: 1, linkedToTheRecordItNames: true },
          decisions: ['exclude_object', 'ignore'],
          defaultDecision: 'ignore',
        },
      ]),
    ).toEqual([
      'gaps the target holds against the rows (1, dry run):',
      '  [warning] Account.Ext_Id__c  unique_value_collision: 1 record(s) (1 value(s) already ' +
        'in the target; a real run links each row to the record the target holds)',
    ]);
  });

  it("gives a dry run's --json the changes for the target's admin, from its metadata and its rows", () => {
    const simulated: ForgeGap[] = [
      {
        id: 'picklist_value_refused|Case|Origin|Support|Fax',
        kind: 'picklist_value_refused',
        severity: 'warning',
        source: 'simulation',
        objectApiName: 'Case',
        field: 'Origin',
        recordType: 'Support',
        value: 'Fax',
        rows: 4,
        detail: { reason: 'record-type', replacement: 'Phone' },
        decisions: ['map_value'],
      },
    ];
    const metadata: ForgeGap[] = [
      {
        id: 'validation_rule|Contact|||Phone_Format',
        kind: 'validation_rule',
        severity: 'warning',
        source: 'metadata',
        objectApiName: 'Contact',
        rows: 0,
        detail: { rule: 'Phone_Format', message: 'Phone is wrong' },
        decisions: ['ignore'],
      },
      {
        id: 'api_budget|Account|||',
        kind: 'api_budget',
        severity: 'warning',
        source: 'metadata',
        objectApiName: 'Account',
        rows: 0,
        decisions: ['ignore'],
      },
    ];

    const { adminChanges } = dryRunAdminChanges(true, { gaps: metadata }, simulated);
    expect(adminChanges).toEqual([
      {
        objectApiName: 'Case',
        recordType: 'Support',
        changes: [
          expect.objectContaining({
            change: 'select_picklist_value',
            field: 'Origin',
            value: 'Fax',
            rows: 4,
            setup:
              'Setup > Object Manager > Case > Record Types > Support > Origin > Edit: add "Fax" to the selected values',
          }),
        ],
      },
      {
        objectApiName: 'Contact',
        changes: [
          expect.objectContaining({ change: 'deactivate_validation_rule', value: 'Phone_Format' }),
        ],
      },
    ]);
    // A run that writes says none, nor a dry run whose gaps no change cures.
    expect(dryRunAdminChanges(false, { gaps: metadata }, simulated)).toEqual({});
    expect(dryRunAdminChanges(true, { gaps: [metadata[1]] }, undefined)).toEqual({});
  });

  it("asks the target's admin to turn off no validation rule the run's mute lifts", () => {
    // With --mute-automation, the gap line said the mute lifts the rule, and
    // adminChanges still asked to deactivate it.
    const rule: ForgeGap = {
      id: 'validation_rule|Contact|Email||Email_Required',
      kind: 'validation_rule',
      severity: 'warning',
      source: 'metadata',
      objectApiName: 'Contact',
      field: 'Email',
      rows: 0,
      detail: { rule: 'Email_Required', message: 'An email is required.' },
      decisions: ['leave_empty', 'ignore'],
    };
    const lifted = [
      {
        objectApiName: 'Contact',
        kind: 'validationRule' as const,
        name: 'Email_Required',
        permission: 'Bypass_VR',
        permissionSet: 'Data_Load',
      },
    ];

    expect(dryRunAdminChanges(true, { gaps: [rule] }, undefined, lifted)).toEqual({});
    // Without the mute, or for another rule, it is still asked.
    expect(dryRunAdminChanges(true, { gaps: [rule] }, undefined).adminChanges).toEqual([
      {
        objectApiName: 'Contact',
        changes: [
          expect.objectContaining({
            change: 'deactivate_validation_rule',
            value: 'Email_Required',
          }),
        ],
      },
    ]);
    expect(
      dryRunAdminChanges(true, { gaps: [rule] }, undefined, [
        { ...lifted[0], name: 'Phone_Format' },
      ]).adminChanges,
    ).toHaveLength(1);
  });

  it('says the decisions the run applied and on how many records', () => {
    const decisionsApplied = [
      {
        kind: 'map_value' as const,
        objectApiName: 'Case',
        field: 'Origin',
        recordType: 'Support',
        from: 'Fax',
        to: 'Phone',
        rows: 3,
      },
      { kind: 'truncate' as const, objectApiName: 'Case', field: 'Subject', rows: 1 },
    ];

    expect(decisionLines(decisionsApplied)).toEqual([
      'decisions applied (2):',
      '  Case.Origin  map_value "Fax" → "Phone" (record type Support): 3 record(s)',
      '  Case.Subject  truncate: 1 record(s)',
    ]);
    expect(summaryLines(summary({ decisionsApplied }))).toEqual(
      expect.arrayContaining(decisionLines(decisionsApplied)),
    );
    expect(jsonResult(summary({ decisionsApplied })).decisionsApplied).toEqual(decisionsApplied);
  });

  it('says, and hands a CI job, the records a call may have written that removing the run cannot reach', () => {
    const mayHaveBeenWritten = [
      { objectApiName: 'Contact', sourceIds: ['003000000000001AAA', '003000000000002AAA'] },
    ];
    const lines = summaryLines(summary({ failedCount: 2, mayHaveBeenWritten }));

    expect(lines).toContain(
      'may be in the target, under ids the run never learned (--remove cannot reach them):',
    );
    expect(lines).toContain('  Contact  2 record(s)');
    expect(jsonResult(summary({ mayHaveBeenWritten })).mayHaveBeenWritten).toEqual(
      mayHaveBeenWritten,
    );
    expect(jsonResult(summary({}))).not.toHaveProperty('mayHaveBeenWritten');
  });

  it('says, and hands a CI job, the objects a read stopped at the records-per-object cap', () => {
    // The results panel named them; the command line printed nothing, and a
    // capped clone read as complete.
    const cappedObjects = { perObject: 2, objects: ['Contact', 'Case'] };
    const capped = summary({ cappedObjects });

    const lines = summaryLines(capped);
    const heading = lines.indexOf(
      'stopped at 2 records per object (--max), the source holding more, ' +
        'which were not cloned (2 object(s)):',
    );
    expect(heading).toBeGreaterThan(-1);
    expect(lines.slice(heading + 1, heading + 3)).toEqual(['  Contact', '  Case']);
    expect(jsonResult(capped).cappedObjects).toEqual(cappedObjects);
    expect(summaryLines(summary({})).some((line) => line.startsWith('stopped at'))).toBe(false);
    expect(jsonResult(summary({}))).not.toHaveProperty('cappedObjects');
  });

  it('says, and hands a CI job, the objects a read was cut at the read ceiling, as it says the capped ones', () => {
    // The help said such an object was said TRUNCATED; the summary named the
    // objects --max stopped and none of those --max-records-per-object cut.
    const truncated = summary({ truncatedObjects: ['Contact', 'Task'] });

    const lines = summaryLines(truncated, false, 500);
    const heading = lines.indexOf(
      'TRUNCATED at 500 records per object (--max-records-per-object), the source holding ' +
        'more, which were not cloned (2 object(s)):',
    );
    expect(heading).toBeGreaterThan(-1);
    expect(lines.slice(heading + 1, heading + 3)).toEqual(['  Contact', '  Task']);
    expect(jsonResult(truncated, 500).truncatedObjects).toEqual({
      perObject: 500,
      objects: ['Contact', 'Task'],
    });
    expect(summaryLines(summary({}), false, 500).some((line) => line.startsWith('TRUNCATED'))).toBe(
      false,
    );
    expect(jsonResult(summary({}), 500)).not.toHaveProperty('truncatedObjects');
  });

  it('says the cap, the read ceiling, contact points kept and what a removal cannot reach in the words of the environment that relays the run', () => {
    // Relayed by sandforge-env, the summary named --max, --max-records-per-object,
    // --keep-contact-points and --remove: flags its reader never gives, the
    // environment setting the clone from its file and taking it back by its destroy.
    const relayed = summary({
      cappedObjects: { perObject: 2, objects: ['Contact'] },
      truncatedObjects: ['Task'],
      mayHaveBeenWritten: [{ objectApiName: 'Contact', sourceIds: ['003000000000001AAA'] }],
      contactPoints: { neutralized: false, fields: [], values: 0 },
    });
    vi.stubEnv('SANDFORGE_RELAYED_BY', 'sandforge env apply');
    let lines: string[];
    try {
      lines = summaryLines(relayed, false, 500);
    } finally {
      vi.unstubAllEnvs();
    }

    expect(lines).toContain(
      'stopped at 2 records per object (maxRecordsPerObject), the source holding more, which ' +
        'were not cloned (1 object(s)):',
    );
    expect(lines).toContain(
      'TRUNCATED at 500 records per object, the source holding more, which were not cloned ' +
        '(1 object(s)):',
    );
    expect(lines).toContain(
      'may be in the target, under ids the run never learned (destroy cannot reach them):',
    );
    expect(lines).toContain(
      "contact points: written as read (keepContactPoints): the target's flows and email alerts " +
        'may reach the people the records name',
    );
    expect(lines.join('\n')).not.toMatch(/--max|--keep-contact-points|--remove/);
  });

  it('says how many calls the run sent to both orgs, where it counted them', () => {
    const counted = summary({ apiCalls: 64 });

    expect(summaryLines(counted)).toContain('calls:   64 (requests the run sent to both orgs)');
    expect(jsonResult(counted).apiCalls).toBe(64);
    expect(summaryLines(summary({})).some((line) => line.startsWith('calls:'))).toBe(false);
    expect(jsonResult(summary({}))).not.toHaveProperty('apiCalls');
  });

  it('tells a CI job and the text summary whether the contact points went neutralized, and how many', () => {
    const contactPoints = {
      neutralized: true,
      fields: [{ objectApiName: 'Contact', field: 'Phone', kind: 'phone' as const, values: 4 }],
      values: 4,
    };
    const neutralized = summary({ contactPoints });

    expect(jsonResult(neutralized).contactPoints).toEqual(contactPoints);
    expect(summaryLines(neutralized)).toContain('  Contact.Phone  4');
    expect(jsonResult(summary({}))).not.toHaveProperty('contactPoints');

    const kept = summary({ contactPoints: { neutralized: false, fields: [], values: 0 } });
    expect(jsonResult(kept).contactPoints).toEqual({ neutralized: false, fields: [], values: 0 });
    expect(summaryLines(kept).some((line) => line.includes('written as read'))).toBe(true);
  });

  it('gives a CI job the rows the run read of each object, the size of the clone', () => {
    // Discovery counts each whole table; a record-scoped clone reads a few
    // rows of each, and nothing in the summary said how many.
    const readByObject = [
      { objectApiName: 'Opportunity', read: 1 },
      { objectApiName: 'OpportunityLineItem', read: 3 },
    ];

    expect(jsonResult(summary({ readByObject })).readByObject).toEqual(readByObject);
    // Of a clone a stop cut, those of them never sent; no such key on one that went to its end.
    const notSentByObject = [{ objectApiName: 'Contact', notSent: 9 }];
    expect(jsonResult(summary({ readByObject, notSentByObject })).notSentByObject).toEqual(
      notSentByObject,
    );
    expect(jsonResult(summary({ readByObject }))).not.toHaveProperty('notSentByObject');
  });

  it('does not call a dry run that found records to insert a failure', () => {
    expect(failedOutright(summary({ successCount: 0, wouldInsertCount: 3, failedCount: 1 }))).toBe(
      false,
    );
  });

  it('lets a CI job tell the rows of the remap table the run created from the rest', () => {
    const result = jsonResult(
      summary({
        remapTable: {
          '001000000000001SRC': '001000000000001AAA',
          '001000000000002SRC': '001000000000002AAA',
          '001000000000003SRC': '001000000000003AAA',
          '01m000000000001SRC': '01m000000000001AAA',
        },
        // Linked to the account the target held, and business hours matched by name.
        existingSourceIds: ['001000000000002SRC', '01m000000000001SRC'],
        // Written over by `--upsert`.
        updatedSourceIds: ['001000000000003SRC'],
      }),
    );

    const notCreated = new Set([...result.existingSourceIds, ...result.updatedSourceIds]);
    expect(Object.keys(result.remapTable).filter((id) => !notCreated.has(id))).toEqual([
      '001000000000001SRC',
    ]);
  });

  it("gives what removing the run's records takes: what it created per object, what goes with it, and when it wrote", () => {
    const createdByObject = [
      { objectApiName: 'Account', sourceIds: ['001000000000001SRC'] },
      { objectApiName: 'Contact', sourceIds: ['003000000000001SRC'] },
    ];
    const writtenBetween = { first: '2026-10-01T10:00:00.000Z', last: '2026-10-01T10:00:05.000Z' };

    const result = jsonResult(
      summary({
        createdByObject,
        withTheirRecordSourceIds: ['003000000000002SRC'],
        writtenBetween,
      }),
    );

    expect(result.createdByObject).toEqual(createdByObject);
    expect(result.withTheirRecordSourceIds).toEqual(['003000000000002SRC']);
    expect(result.writtenBetween).toEqual(writtenBetween);
    // A dry run dates nothing and links nothing with a record it created.
    expect(jsonResult(summary({}))).not.toHaveProperty('writtenBetween');
    expect(jsonResult(summary({}))).not.toHaveProperty('withTheirRecordSourceIds');
  });

  it('does not call a run that updated or linked records a failure, however many others failed', () => {
    expect(failedOutright(summary({ successCount: 0, updatedCount: 2, failedCount: 5 }))).toBe(
      false,
    );
    expect(failedOutright(summary({ successCount: 0, linkedCount: 1, failedCount: 5 }))).toBe(
      false,
    );
    expect(failedOutright(summary({ successCount: 0, failedCount: 5 }))).toBe(true);
    expect(failedOutright(summary({ successCount: 0, failedCount: 0 }))).toBe(false);
  });

  it('calls a run whose reads all failed a failure, though a failed read counts no record', () => {
    // The clone never learned how many rows the object it could not read
    // held: none is counted, and the command still exits on a failure.
    const unread = summary({ successCount: 0, failedCount: 0, failedReads: ['Opportunity'] });

    expect(failedOutright(unread)).toBe(true);
    expect(failedOutright({ ...unread, successCount: 2 })).toBe(false);
  });

  it('exits on a failure exactly when the run is recorded one, whatever its errors name', () => {
    // Its only object skipped whole, the run wrote nothing and its history
    // entry said failure, while the command exited as though it had done
    // its job.
    const skipped = {
      objectApiName: 'Case',
      stage: 'scope' as const,
      failedCount: 0,
      attemptedCount: 0,
      skipped: true,
      samples: [],
    };
    expect(failedOutright(summary({ successCount: 0, errors: [skipped] }))).toBe(true);
    expect(failedOutright(summary({ errors: [skipped] }))).toBe(false);
    // Lookups the second pass left empty: partial, as the history records it.
    const leftEmpty = {
      objectApiName: '__pass2__',
      stage: 'insert' as const,
      failedCount: 2,
      attemptedCount: 2,
      samples: [],
    };
    expect(failedOutright(summary({ errors: [leftEmpty] }))).toBe(false);
  });

  it('tells a CI job which errors are reference data unmatched, an object skipped whole and orders left drafts', () => {
    // Dropped from each error, the two flags left a job reading unmatched
    // reference data as rows held back, and a skipped object counting none
    // as a note.
    const reference = {
      objectApiName: 'BusinessHours',
      stage: 'scope' as const,
      failedCount: 1,
      attemptedCount: 2,
      referenceData: true,
      samples: [],
    };
    const skipped = {
      objectApiName: 'Contract',
      stage: 'scope' as const,
      failedCount: 0,
      attemptedCount: 0,
      skipped: true,
      samples: [],
    };
    const held = {
      objectApiName: 'FeedItem',
      stage: 'scope' as const,
      failedCount: 2,
      attemptedCount: 0,
      samples: [],
    };

    const drafts = {
      objectApiName: 'Order',
      stage: 'insert' as const,
      failedCount: 1,
      attemptedCount: 1,
      leftDraft: true,
      samples: [],
    };

    expect(jsonResult(summary({ errors: [reference, skipped, held, drafts] })).errors).toEqual([
      reference,
      skipped,
      held,
      drafts,
    ]);
  });

  it('gives a CI job a step of the run under its key, and its name in words', () => {
    const step = {
      objectApiName: '__expandOrphanParents__',
      stage: 'insert' as const,
      failedCount: 1,
      attemptedCount: 1,
      samples: [],
      parentsNotCopied: [{ objectApiName: 'Contact', count: 1 }],
    };
    expect(jsonResult(summary({ errors: [step] })).errors).toEqual([
      { ...step, name: 'Contact, brought along as a missing parent' },
    ]);
  });

  it('gives a CI job the records never sent, and the code of why', () => {
    const unsent = {
      objectApiName: 'OrderItem',
      stage: 'insert' as const,
      failedCount: 3,
      attemptedCount: 3,
      samples: [],
      notSent: 3,
      code: 'ORG_TEMPORARILY_UNREACHABLE' as const,
    };
    const run = summary({ failedCount: 3, errors: [unsent] });
    expect(jsonResult(run).errors).toEqual([unsent]);
    expect(summaryLines(run)).toContain('failed:  3 (3 of them never sent to the target)');
  });

  it('names the objects whose read failed on the failed line, and to a CI job', () => {
    const unread = summary({ failedCount: 1, failedReads: ['Contact', 'Case'] });

    expect(summaryLines(unread)).toContain('failed:  1 (read failed: Contact, Case)');
    expect(summaryLines(summary({ failedCount: 1 }))).toContain('failed:  1');
    expect(jsonResult(unread).failedReads).toEqual(['Contact', 'Case']);
  });

  describe('with --files', () => {
    const files = {
      maxFileBytes: 10 * 1_048_576,
      objects: [
        {
          objectApiName: 'ContentDocument' as const,
          planned: 2,
          plannedBytes: 3_072,
          copied: 1,
          failed: 1,
        },
        {
          objectApiName: 'Attachment' as const,
          planned: 1,
          plannedBytes: 512,
          copied: 1,
          failed: 0,
        },
      ],
      links: 1,
      leftOut: [
        {
          objectApiName: 'ContentDocument' as const,
          sourceId: '069000000000001AAA',
          name: 'Scan',
          bytes: 12 * 1_048_576,
          reason: 'too-large' as const,
        },
      ],
      remainingStorageBytes: 200 * 1_048_576,
    };

    it('counts the files per object, the links, the storage left and every file left out', () => {
      const lines = summaryLines(summary({ files }));

      expect(lines).toEqual(
        expect.arrayContaining([
          'files (up to 10 MB each):',
          '  ContentDocument  1 of 2 copied (3 KB), 1 failed',
          '  Attachment  1 of 1 copied (512 B)',
          '  links to other cloned records: 1',
          '  target file storage left: 200 MB',
          '  left out (1):',
          '    ContentDocument  Scan  12 MB — larger than 10 MB',
        ]),
      );
    });

    it('lists on a dry run every file it would copy and the size, and writes nothing', () => {
      const wouldCopy = [
        {
          objectApiName: 'ContentDocument' as const,
          sourceId: '069000000000002AAA',
          name: 'Plan',
          bytes: 2_048,
        },
        {
          objectApiName: 'Attachment' as const,
          sourceId: '00P000000000001AAA',
          name: 'log.txt',
          bytes: 512,
        },
      ];
      const lines = summaryLines(
        summary({ successCount: 0, files: { ...files, wouldCopy } }),
        true,
      );

      expect(lines).toEqual(
        expect.arrayContaining([
          '  ContentDocument  2 would be copied (3 KB, dry run, nothing written)',
          '  would copy (2):',
          '    ContentDocument  Plan  2 KB',
          '    Attachment  log.txt  512 B',
        ]),
      );
      expect(lines.some((line) => line.includes('copied (3 KB), 1 failed'))).toBe(false);
    });

    it('hands the files to a CI job in the JSON summary', () => {
      expect(jsonResult(summary({ files })).files).toEqual(files);
      expect(jsonResult(summary({})).files).toBeUndefined();
    });

    it('says on a dry run that the files could not all be looked up, never that there is none to copy', () => {
      const lookupFailure =
        'The files of the records to clone could not all be looked up in the source ' +
        '(QUERY_TIMEOUT: Your query request was running for too long.). ' +
        'Run it again, or leave the files out.';
      const nothingFound = { maxFileBytes: files.maxFileBytes, objects: [], links: 0, leftOut: [] };
      const failed = { ...nothingFound, wouldCopy: [], lookupFailure };

      const lines = summaryLines(summary({ successCount: 0, files: failed }), true);

      expect(lines).toEqual(
        expect.arrayContaining([
          'files (up to 10 MB each):',
          `  ${lookupFailure}`,
          '  A real run stops here, before writing anything.',
        ]),
      );
      expect(lines).not.toContain('  none to copy');
      expect(jsonResult(summary({ files: failed })).files?.lookupFailure).toBe(lookupFailure);
      // Every lookup answered and found nothing: then there is none to copy.
      expect(
        summaryLines(summary({ successCount: 0, files: { ...nothingFound, wouldCopy: [] } }), true),
      ).toContain('  none to copy');
    });

    it('says on a dry run that the files could not all be looked up beside those it found', () => {
      const lookupFailure =
        'The files of the records to clone could not all be looked up in the source ' +
        '(QUERY_TIMEOUT: Your query request was running for too long.). ' +
        'Run it again, or leave the files out.';

      const lines = summaryLines(summary({ files: { ...files, lookupFailure } }), true);

      expect(lines).toEqual(
        expect.arrayContaining([
          `  ${lookupFailure}`,
          '  ContentDocument  2 would be copied (3 KB, dry run, nothing written)',
        ]),
      );
    });
  });

  it("names, per object, the fields left empty because they hold a file's content", () => {
    const fileContentFieldsLeftOut = [
      { objectApiName: 'Account', fields: ['Logo__c'] },
      { objectApiName: 'QuoteDocument', fields: ['Document'] },
    ];

    const lines = summaryLines(summary({ fileContentFieldsLeftOut }));

    expect(lines).toEqual(
      expect.arrayContaining([
        "left empty, as they hold a file's content (2 object(s)):",
        '  Account  Logo__c',
        '  QuoteDocument  Document',
      ]),
    );
    expect(jsonResult(summary({ fileContentFieldsLeftOut })).fileContentFieldsLeftOut).toEqual(
      fileContentFieldsLeftOut,
    );
    expect(summaryLines(summary({})).some((line) => line.includes("a file's content"))).toBe(false);
    expect(jsonResult(summary({})).fileContentFieldsLeftOut).toBeUndefined();
  });

  it('names, per object, the encrypted fields left out because the source user reads them masked', () => {
    const encryptedFieldsLeftOut = [{ objectApiName: 'Contact', fields: ['SSN__c', 'Tax__c'] }];

    const lines = summaryLines(summary({ encryptedFieldsLeftOut }));

    expect(lines).toEqual(
      expect.arrayContaining([
        'left out, encrypted, never copied as masks: the user the source is read as lacks View ' +
          'Encrypted Data (1 object(s)):',
        '  Contact  SSN__c, Tax__c',
      ]),
    );
    expect(jsonResult(summary({ encryptedFieldsLeftOut })).encryptedFieldsLeftOut).toEqual(
      encryptedFieldsLeftOut,
    );
    expect(summaryLines(summary({})).some((line) => line.includes('encrypted'))).toBe(false);
    expect(jsonResult(summary({})).encryptedFieldsLeftOut).toBeUndefined();

    // The source never answered: no permission is said to lack.
    const unread = [{ ...encryptedFieldsLeftOut[0], encryptedUnread: 'ECONNRESET' }];
    expect(summaryLines(summary({ encryptedFieldsLeftOut: unread }))).toContain(
      'left out, encrypted, never copied as masks: whether the user the source is read as has ' +
        'View Encrypted Data could not be read (ECONNRESET) (1 object(s)):',
    );
  });

  it('names, per object and field, the picklist values replaced or left out, and why', () => {
    const picklistValuesChanged = [
      {
        objectApiName: 'Order__c',
        field: 'Status__c',
        reason: 'record-type' as const,
        values: ['Old'],
        rows: 2,
        recordType: 'Retail',
        replacedBy: 'New',
        replacement: 'default' as const,
      },
      {
        objectApiName: 'Invoice__c',
        field: 'Kind__c',
        reason: 'not-in-target' as const,
        values: ['Gone'],
        rows: 1,
      },
    ];

    const lines = summaryLines(summary({ picklistValuesChanged }));

    expect(lines).toEqual(
      expect.arrayContaining([
        'picklist values not written as read (2 object(s)):',
        '  Order__c  Status__c on 2 rows: "Old" not allowed for record type Retail, replaced by "New", the default of record type Retail',
        '  Invoice__c  Kind__c on 1 row: "Gone" not a value of the field in the target, left out',
      ]),
    );
    expect(jsonResult(summary({ picklistValuesChanged })).picklistValuesChanged).toEqual(
      picklistValuesChanged,
    );
    expect(summaryLines(summary({})).some((line) => line.includes('picklist'))).toBe(false);
    expect(jsonResult(summary({})).picklistValuesChanged).toBeUndefined();
  });

  it('names, per object, the rows written in another currency and the amounts converted into it', () => {
    const currenciesReplaced = [
      {
        objectApiName: 'Opportunity',
        from: 'GBP',
        to: 'USD',
        chosenBy: 'corporate' as const,
        rows: 1,
        fields: ['Amount'],
      },
    ];

    const lines = summaryLines(summary({ currenciesReplaced }));

    expect(lines).toEqual(
      expect.arrayContaining([
        'written in another currency (1 object(s)):',
        "  Opportunity  1 row(s) in GBP written in USD, the target's corporate currency, GBP not " +
          "being active there: amounts converted at the source's rates (Amount)",
      ]),
    );
    expect(jsonResult(summary({ currenciesReplaced })).currenciesReplaced).toEqual(
      currenciesReplaced,
    );
    expect(summaryLines(summary({})).some((line) => line.includes('currency'))).toBe(false);
    expect(jsonResult(summary({})).currenciesReplaced).toBeUndefined();
    expect(jsonResult(summary({ listPricesLeftOut: 2 })).listPricesLeftOut).toBe(2);
    expect(jsonResult(summary({ pricesAtStandard: 3 })).pricesAtStandard).toBe(3);
  });

  describe('the record type the target gives the records sent without one', () => {
    const RETAIL = { developerName: 'SFX_Retail', label: 'SFX Retail' };

    it('says on a dry run the type the only one open to the user would give them, and why they go without one', () => {
      const recordTypesGiven = [
        {
          objectApiName: 'Opportunity',
          rows: 23,
          why: { masterInSource: 22, decidedDefault: 1 },
          predicted: { ...RETAIL, basis: 'onlyOneOpen' as const },
        },
        {
          objectApiName: 'Account',
          rows: 1,
          why: { masterInSource: 1 },
          predicted: {
            developerName: 'Business_Account',
            label: 'Business Account',
            basis: 'userDefault' as const,
          },
        },
        { objectApiName: 'Case', rows: 2, why: { notRead: 2 } },
      ];

      const lines = summaryLines(summary({ recordTypesGiven, wouldInsertCount: 26 }), true);

      expect(lines).toEqual(
        expect.arrayContaining([
          'record types the target would give the records created without one (3 object(s)):',
          '  Opportunity  23 record(s) (22 on Master in the source, 1 sent to the default by ' +
            'your decision): would go in as SFX_Retail (SFX Retail), the only other Opportunity ' +
            'record type open to the user the run writes as, whose describe names Master the default',
          '  Account  1 record(s) on Master in the source: would go in as Business_Account ' +
            '(Business Account), the default record type of the user the run writes as',
          '  Case  2 record(s) whose record type the run does not write: would go in on Master, ' +
            'which the target gives a record sent without one for the user the run writes as',
        ]),
      );
      expect(jsonResult(summary({ recordTypesGiven })).recordTypesGiven).toEqual(recordTypesGiven);
    });

    it('says once written what they were read back holding, on how many of them', () => {
      const lines = summaryLines(
        summary({
          recordTypesGiven: [
            {
              objectApiName: 'Opportunity',
              rows: 1240,
              why: { masterInSource: 1240 },
              predicted: { ...RETAIL, basis: 'onlyOneOpen' },
              readBack: { read: 200, types: [{ ...RETAIL, rows: 200 }] },
            },
          ],
        }),
      );

      expect(lines).toEqual(
        expect.arrayContaining([
          'record types the target gave the records created without one (1 object(s)):',
          '  Opportunity  1240 record(s) on Master in the source: went in as SFX_Retail ' +
            '(SFX Retail), read back on 200 of 1240',
        ]),
      );
    });

    it('says what the target holds when it is not what the describe said, and names its automation', () => {
      const lines = summaryLines(
        summary({
          recordTypesGiven: [
            {
              objectApiName: 'Opportunity',
              rows: 23,
              why: { masterInSource: 23 },
              predicted: { ...RETAIL, basis: 'onlyOneOpen' },
              readBack: {
                read: 23,
                types: [
                  { developerName: 'SFX_Other', label: 'SFX Other', rows: 20 },
                  { ...RETAIL, rows: 3 },
                ],
              },
            },
          ],
        }),
      );

      expect(lines).toContain(
        '  Opportunity  23 record(s) on Master in the source: read back on 23: 20 SFX_Other ' +
          '(SFX Other), 3 SFX_Retail (SFX Retail); the describe said SFX_Retail: an automation ' +
          'of the target sets the record type',
      );
    });

    it("says the org's words when what they hold could not be read back", () => {
      const lines = summaryLines(
        summary({
          recordTypesGiven: [
            {
              objectApiName: 'Opportunity',
              rows: 1,
              why: { masterInSource: 1 },
              predicted: { ...RETAIL, basis: 'onlyOneOpen' },
              readBack: {
                read: 0,
                types: [],
                unread: 'INVALID_TYPE: sObject type is not supported.',
              },
            },
          ],
        }),
      );

      expect(lines).toContain(
        '  Opportunity  1 record(s) on Master in the source: went in, its describe says, as ' +
          'SFX_Retail (SFX Retail), the only other Opportunity record type open to the user the ' +
          'run writes as, whose describe names Master the default; the record types they hold ' +
          'could not be read back: INVALID_TYPE: sObject type is not supported.',
      );
    });

    it('says on a dry run whose mute would assign sets that they may open other types, which a real run reads again', () => {
      const recordTypesGiven = [
        {
          objectApiName: 'Opportunity',
          rows: 1,
          why: { masterInSource: 1 },
          predicted: { ...RETAIL, basis: 'onlyOneOpen' as const },
        },
      ];
      const said =
        '  the permission sets a real run assigns to mute the automation may open other record ' +
        'types to the user it writes as: it reads them again once assigned, and its summary says ' +
        'what the target gave';

      expect(summaryLines(summary({ recordTypesGiven }), true, undefined, true)).toContain(said);
      expect(summaryLines(summary({ recordTypesGiven }), true, undefined, false)).not.toContain(
        said,
      );
      expect(summaryLines(summary({ recordTypesGiven }), false, undefined, true)).not.toContain(
        said,
      );
    });

    it('says nothing, and gives nothing under --json, of a run that created none without one', () => {
      expect(summaryLines(summary({})).some((line) => line.includes('record type'))).toBe(false);
      expect(jsonResult(summary({})).recordTypesGiven).toBeUndefined();
    });
  });

  it('says on a dry run the currency a gap of an inactive currency writes its rows in, and the amounts converted', () => {
    const gaps: ForgeGap[] = [
      {
        id: 'currency_inactive|Opportunity|CurrencyIsoCode||GBP',
        kind: 'currency_inactive' as const,
        severity: 'warning' as const,
        source: 'simulation' as const,
        objectApiName: 'Opportunity',
        field: 'CurrencyIsoCode',
        value: 'GBP',
        rows: 1,
        detail: { replacement: 'USD', amountsConverted: ['Amount'] },
        decisions: ['map_value' as const],
      },
    ];

    expect(simulationGapLines(gaps)).toEqual([
      'gaps the target holds against the rows (1, dry run):',
      '  [warning] Opportunity.CurrencyIsoCode  currency_inactive "GBP": 1 record(s) ' +
        '(written as "USD"; amounts converted into it: Amount)',
    ]);
  });

  it('names each field rows were written again without, what refused it — a validation rule, a restricted picklist or a lookup filter — and why', () => {
    const writtenWithoutFields = [
      {
        objectApiName: 'Contact',
        rows: 2,
        fields: [
          {
            field: 'Phone',
            refusedBy: 'validation-rule' as const,
            reason: 'FIELD_CUSTOM_VALIDATION_EXCEPTION: Bad phone',
            rows: 2,
          },
          {
            field: 'Rating__c',
            refusedBy: 'restricted-picklist' as const,
            reason:
              'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: bad value for restricted picklist field: Yes',
            rows: 1,
          },
          {
            field: 'Preferred_Account__c',
            refusedBy: 'lookup-filter' as const,
            reason: 'FIELD_FILTER_VALIDATION_EXCEPTION: Value does not exist',
            rows: 1,
          },
          // Recorded before a picklist's refusal was written again: a rule's.
          { field: 'Email', reason: 'FIELD_CUSTOM_VALIDATION_EXCEPTION: Bad mail', rows: 1 },
          {
            field: 'Kind__c',
            refusedBy: 'restricted-picklist' as const,
            reason: 'bad value for restricted picklist field: Odd',
            rows: 1,
            replacedWith: 'Low',
            firstOf: 'record-type' as const,
          },
        ],
      },
    ];

    const lines = summaryLines(summary({ writtenWithoutFields }));

    expect(lines).toEqual(
      expect.arrayContaining([
        'written again without a field the target refused (1 object(s)):',
        '  Contact.Phone  2 record(s) — a validation rule refused it — FIELD_CUSTOM_VALIDATION_EXCEPTION: Bad phone',
        '  Contact.Rating__c  1 record(s) — a restricted picklist refused its value — ' +
          'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: bad value for restricted picklist field: Yes',
        '  Contact.Preferred_Account__c  1 record(s) — a lookup filter refused the record it ' +
          'names — FIELD_FILTER_VALIDATION_EXCEPTION: Value does not exist',
        '  Contact.Email  1 record(s) — a validation rule refused it — FIELD_CUSTOM_VALIDATION_EXCEPTION: Bad mail',
        '  Contact.Kind__c  1 record(s) — a restricted picklist refused its value — written with ' +
          '"Low", the first value its record type takes — bad value for restricted picklist field: Odd',
      ]),
    );
    expect(jsonResult(summary({ writtenWithoutFields })).writtenWithoutFields).toEqual(
      writtenWithoutFields,
    );
    expect(summaryLines(summary({})).some((line) => line.includes('validation rule'))).toBe(false);
    expect(jsonResult(summary({}))).not.toHaveProperty('writtenWithoutFields');
  });

  it('says the rows sent again for a record lock, and what became of them, printed and as JSON', () => {
    const sentAgainForALock = [
      {
        objectApiName: 'FeedItem',
        write: 'insert' as const,
        rows: 2006,
        written: 2006,
        stillLocked: 0,
        tries: 2,
      },
    ];

    expect(summaryLines(summary({ sentAgainForALock }))).toEqual(
      expect.arrayContaining([
        'refused because the target could not lock a record their write needed ' +
          '(UNABLE_TO_LOCK_ROW), and sent again (1 object(s)):',
        '  FeedItem  2006 record(s), up to 2 times: 2006 written',
      ]),
    );
    expect(jsonResult(summary({ sentAgainForALock })).sentAgainForALock).toEqual(sentAgainForALock);
    expect(summaryLines(summary({})).join('\n')).not.toContain('UNABLE_TO_LOCK_ROW');
    expect(jsonResult(summary({}))).not.toHaveProperty('sentAgainForALock');
  });

  it('prints the reason an object was held back, from its error samples', () => {
    const lines = summaryLines(
      summary({
        successCount: 0,
        failedCount: 2,
        errors: [
          {
            objectApiName: 'Case',
            stage: 'scope',
            failedCount: 2,
            attemptedCount: 0,
            samples: [
              {
                recordSummary: 'RecordType=Partner_Case (2 records)',
                messages: ['RECORD_TYPE_UNAVAILABLE: 2 Case records use record type Partner_Case.'],
              },
            ],
          },
        ],
      }),
    );

    expect(lines).toContain('  [scope] Case  2/0');
    expect(lines).toContain('    RecordType=Partner_Case (2 records)');
    expect(lines).toContain(
      '      └ RECORD_TYPE_UNAVAILABLE: 2 Case records use record type Partner_Case.',
    );
  });

  it('says once under an object what to do about its contacts of person accounts refused', () => {
    const refusal = 'INVALID_CROSS_REFERENCE_KEY: Cannot select a person account';
    const lines = summaryLines(
      summary({
        successCount: 0,
        failedCount: 2,
        errors: [
          {
            objectApiName: 'Contact',
            stage: 'insert',
            failedCount: 2,
            attemptedCount: 2,
            samples: [
              { recordSummary: 'one', messages: [refusal] },
              { recordSummary: 'another', messages: [refusal] },
            ],
          },
        ],
      }),
    );

    const from = lines.indexOf('  [insert] Contact  2/2');
    expect(lines.slice(from + 1, from + 5)).toEqual([
      '    one',
      `      └ ${refusal}`,
      '    another',
      `      └ ${refusal}`,
    ]);
    expect(lines[from + 5]).toContain('    what to do: the account it names is a person account');
    expect(lines.filter((line) => line.includes('what to do'))).toHaveLength(1);
  });

  it('prints every group of errors an object carries, not the first two', () => {
    // Grouped by reason, the samples say why each group failed: a product
    // clone's 31 held-back products came in groups of 21, 7 and 3, and the
    // command printed the first two.
    const group = (count: number, why: string) => ({
      recordSummary: `PricebookEntryId → ProductSellingModelOption (${count} records)`,
      messages: [why],
    });
    const lines = summaryLines(
      summary({
        successCount: 0,
        failedCount: 31,
        errors: [
          {
            objectApiName: 'Product2',
            stage: 'scope',
            failedCount: 31,
            attemptedCount: 0,
            samples: [
              group(21, 'first reason'),
              group(7, 'second reason'),
              group(3, 'third reason'),
            ],
          },
        ],
      }),
    );

    expect(lines.filter((line) => line.startsWith('      └ '))).toEqual([
      '      └ first reason',
      '      └ second reason',
      '      └ third reason',
    ]);
  });
});

describe('sandforge-clone object outcomes', () => {
  const event = (status: ForgeProgressEvent['status'], message: string): ForgeProgressEvent => ({
    objectName: 'Contact',
    status,
    progress: 100,
    message,
  });

  it("prints what each object came to, a dry run's counts included", () => {
    expect(
      objectOutcomeLine(event('done', '[dry-run] Contact: 2 record(s) would be inserted')),
    ).toBe('  [dry-run] Contact: 2 record(s) would be inserted');
    expect(objectOutcomeLine(event('error', 'Contact: 1 failed'))).toBe('  Contact: 1 failed');
  });

  it('prints what a dry run read, a step its simulated write ends, and that end', () => {
    expect(
      objectOutcomeLine(event('running', '[dry-run] Contact: 2 record(s) would be inserted')),
    ).toBe('  [dry-run] Contact: 2 record(s) would be inserted');
    expect(
      objectOutcomeLine(event('done', 'Simulated Contact: 2 would be inserted, 0 failed')),
    ).toBe('  Simulated Contact: 2 would be inserted, 0 failed');
    expect(
      objectOutcomeLine(
        event('running', 'Simulating the write of 2 Contact records: nothing is sent...'),
      ),
    ).toBeUndefined();
  });

  it('prints that the run waits for a target no call reaches', () => {
    const waits = waitingForTheTarget('Contact', new Error('getaddrinfo EAI_AGAIN'), 1_500, 0);
    expect(objectOutcomeLine(waits)).toBe(
      '  [waiting] Contact: a call never reached the target (getaddrinfo EAI_AGAIN). ' +
        'Sent again in 2 s (1 of 3).',
    );
  });

  it('prints a skipped object with the reason it was skipped, as it prints the others', () => {
    expect(
      objectOutcomeLine(
        event('skipped', 'Skipped Contact (out of scope: no parent in cache and not the root)'),
      ),
    ).toBe('  Skipped Contact (out of scope: no parent in cache and not the root)');
    expect(objectOutcomeLine(event('skipped', 'Skipped Contact (parent failed)'))).toBe(
      '  Skipped Contact (parent failed)',
    );
  });

  it('prints an object a cancel stopped while it was written, with what it never sent', () => {
    expect(
      objectOutcomeLine(event('stopped', 'Stopped Contact: 200 succeeded, 0 failed, 250 not sent')),
    ).toBe('  Stopped Contact: 200 succeeded, 0 failed, 250 not sent');
  });

  it('prints what the scan of an object added to the run, as the panel shows it', () => {
    const scanned = (message: string): ForgeProgressEvent => ({
      objectName: 'PricebookEntry',
      status: 'scanning',
      progress: 50,
      message,
    });
    expect(
      objectOutcomeLine(scanned('Added 2 standard price book entries the custom prices depend on')),
    ).toBe('  Added 2 standard price book entries the custom prices depend on');
    expect(objectOutcomeLine({ ...scanned(''), message: '' })).toBeUndefined();
  });

  it('prints nothing for a step on the way, or an end that says nothing', () => {
    expect(objectOutcomeLine(event('running', 'Contact: reading'))).toBeUndefined();
    // The scan's opening, at 0, as the executor sends it: the object's own line follows.
    expect(
      objectOutcomeLine({ ...event('scanning', 'Querying Contact records...'), progress: 0 }),
    ).toBeUndefined();
    expect(objectOutcomeLine(event('done', ''))).toBeUndefined();
    expect(objectOutcomeLine(event('skipped', ''))).toBeUndefined();
  });

  describe('of a graph most of which discovery left out', () => {
    const node = (objectApiName: string, overrides: Partial<ForgeGraphNode>): ForgeGraphNode => ({
      objectApiName,
      recordCount: 0,
      fieldCount: 5,
      status: 'idle',
      progress: 0,
      included: false,
      piiFields: [],
      anonymizeFields: [],
      level: 1,
      successCount: 0,
      failureCount: 0,
      errors: [],
      createableFieldCount: 4,
      estimatedSizeMB: 0,
      estimatedApiCalls: 0,
      batchStrategy: 'auto',
      ...overrides,
    });
    /**
     * An opportunity, the objects `emptyTables` names, left out for an empty
     * table, one left out because its count failed, and a campaign nothing
     * read points at.
     */
    const graph = (emptyTables: string[]): ForgeGraph => ({
      nodes: [
        node('Opportunity', { recordCount: 1, included: true, level: 0 }),
        ...emptyTables.map((name) => node(name, {})),
        node('Survey', {
          status: 'error',
          errors: ['Record count unavailable: INSUFFICIENT_ACCESS'],
        }),
        node('Campaign', { recordCount: 40, included: true }),
      ],
      edges: [],
      totalRecords: 41,
      estimatedSizeMB: 0,
      estimatedDurationSeconds: 0,
    });
    const of = (objectName: string, status: ForgeProgressEvent['status'], message: string) => ({
      objectName,
      status,
      progress: 100,
      message,
    });
    /** What the executor says of Survey's skip: left out, and the error discovery gave. */
    const SURVEY_SKIP = 'Skipped Survey (excluded: Record count unavailable: INSUFFICIENT_ACCESS)';
    /** What the run prints of `events`, line by line. */
    const printed = (run: ForgeGraph, events: ForgeProgressEvent[]): string[] => {
      const line = objectOutcomePrinter(run);
      return events.flatMap((e) => line(e) ?? []);
    };

    it('says in one line how many objects it left out for an empty table, where the first comes', () => {
      const lines = printed(graph(['Lead', 'Asset', 'Contract']), [
        of('Opportunity', 'done', '[dry-run] Opportunity: 1 record(s) would be inserted'),
        of('Lead', 'skipped', 'Skipped Lead (excluded)'),
        of('Asset', 'skipped', 'Skipped Asset (excluded)'),
        of('Survey', 'skipped', SURVEY_SKIP),
        of('Contract', 'skipped', 'Skipped Contract (excluded)'),
        of('Campaign', 'skipped', 'Skipped Campaign (out of scope: no parent in cache)'),
      ]);

      expect(lines).toEqual([
        '  [dry-run] Opportunity: 1 record(s) would be inserted',
        '  Skipped 3 objects (excluded: empty tables; --list-objects names them)',
        `  ${SURVEY_SKIP}`,
        '  Skipped Campaign (out of scope: no parent in cache)',
      ]);
    });

    it('names no --list-objects to the reader of a command that relays the run and lists nothing', () => {
      // Relayed by sandforge-env plan, the dry run said "--list-objects names
      // them": a flag of this script the environment does not take.
      for (const relay of ['sandforge env plan', 'sandforge mcp']) {
        vi.stubEnv('SANDFORGE_RELAYED_BY', relay);
        try {
          expect(
            printed(graph(['Lead', 'Asset']), [
              of('Lead', 'skipped', 'Skipped Lead (excluded)'),
              of('Asset', 'skipped', 'Skipped Asset (excluded)'),
            ]),
          ).toEqual(['  Skipped 2 objects (excluded: empty tables)']);
        } finally {
          vi.unstubAllEnvs();
        }
      }
    });

    it('names an empty table when it is the only one left out', () => {
      expect(
        printed(graph(['Lead']), [
          of('Lead', 'skipped', 'Skipped Lead (excluded)'),
          of('Survey', 'skipped', SURVEY_SKIP),
        ]),
      ).toEqual(['  Skipped Lead (excluded)', `  ${SURVEY_SKIP}`]);
    });
  });
});

describe('sandforge-clone describe adapter', () => {
  const field = (name: string, cascadeDelete: boolean) => ({
    name,
    type: 'reference',
    referenceTo: ['Account'],
    relationshipName: `${name}__r`,
    cascadeDelete,
  });

  it('labels a field that cascades on delete as master-detail', () => {
    const raw = {
      name: 'Contact',
      fields: [field('Parent__c', true), field('AccountId', false)],
      childRelationships: [],
    } as unknown as DescribeSObjectResult;

    const adapted = adaptDescribe(raw);

    expect(adapted.fields.map((f) => [f.name, f.isMasterDetail])).toEqual([
      ['Parent__c', true],
      ['AccountId', false],
    ]);
  });

  it('says of each field whether an insert or an update can set it', () => {
    // A person account's lookup at its contact: neither can, and discovery
    // must know it, or the contact orders the account's write.
    const raw = {
      name: 'Account',
      fields: [
        { ...field('PersonContactId', false), createable: false, updateable: false },
        { ...field('ParentId', false), createable: true, updateable: true },
      ],
      childRelationships: [],
    } as unknown as DescribeSObjectResult;

    const adapted = adaptDescribe(raw);

    expect(adapted.fields.map((f) => [f.name, f.createable, f.updateable])).toEqual([
      ['PersonContactId', false, false],
      ['ParentId', true, true],
    ]);
  });

  it("keeps a checkbox's label, which may say something of a person where its name does not", () => {
    const labelled = { ...field('Flag_3__c', false), type: 'boolean', label: 'Union membership' };
    const raw = {
      name: 'Contact',
      fields: [labelled, { ...field('AccountId', false), label: 'Account' }],
      childRelationships: [],
    } as unknown as DescribeSObjectResult;

    expect(adaptDescribe(raw).fields.map((f) => f.label)).toEqual(['Union membership', undefined]);
  });
});

describe('sandforge-clone anonymization', () => {
  /** A discovered node, with the PII fields discovery selected on it. */
  const node = (objectApiName: string, anonymizeFields: string[]): ForgeGraphNode => ({
    objectApiName,
    recordCount: 1,
    fieldCount: 5,
    status: 'idle',
    progress: 0,
    included: true,
    piiFields: anonymizeFields,
    anonymizeFields,
    level: 0,
    successCount: 0,
    failureCount: 0,
    errors: [],
    createableFieldCount: 4,
    estimatedSizeMB: 0,
    estimatedApiCalls: 1,
    batchStrategy: 'auto',
  });
  const graph: ForgeGraph = {
    nodes: [node('Contact', ['Email', 'Phone']), node('Account', [])],
    edges: [],
    totalRecords: 2,
    estimatedSizeMB: 0,
    estimatedDurationSeconds: 0,
  };

  it('asks the run to anonymize the fields discovery selected when --anonymize is given', () => {
    const options = executeOptions(parseArgs(argv('--anonymize')), graph, []);

    expect(options.anonymization).toEqual({
      fields: { Contact: ['Email', 'Phone'] },
      methods: {},
    });
  });

  it('hands the run what discovery names, for the orphan parents it fetches from outside the graph', () => {
    const personalFieldsOf = (fields: Array<{ name: string; type: string }>): string[] =>
      fields.filter((f) => f.type === 'email').map((f) => f.name);

    const options = executeOptions(parseArgs(argv('--anonymize')), graph, [], personalFieldsOf);

    expect(options.anonymization?.personalFieldsOf).toBe(personalFieldsOf);
  });

  it('asks for no anonymization without --anonymize', () => {
    const options = executeOptions(parseArgs(argv()), graph, []);

    expect(options.anonymization).toBeUndefined();
  });

  it('anonymizes every personal field with --anonymize-everything, or the variable, and stays standard otherwise', () => {
    const flagged = parseArgs(argv('--anonymize-everything'));
    expect(flagged).toMatchObject({ anonymize: true, anonymizationMode: 'everything' });
    expect(executeOptions(flagged, graph, []).anonymization?.everything).toBe(true);

    const variable = parseArgs(argv(), { SANDFORGE_ANONYMIZATION: 'everything' });
    expect(variable).toMatchObject({ anonymize: true, anonymizationMode: 'everything' });

    // Nothing changes silently: no flag, no variable, a standard run.
    const standard = parseArgs(argv('--anonymize'), {});
    expect(standard.anonymizationMode).toBe('standard');
    expect(executeOptions(standard, graph, []).anonymization?.everything).toBeUndefined();
  });
});

describe('sandforge-clone contact points', () => {
  const graph: ForgeGraph = {
    nodes: [],
    edges: [],
    totalRecords: 0,
    estimatedSizeMB: 0,
    estimatedDurationSeconds: 0,
  };

  it('has the run neutralize every email address and phone number without --keep-contact-points', () => {
    const args = parseArgs(argv());

    expect(args.keepContactPoints).toBe(false);
    expect(executeOptions(args, graph, []).keepContactPoints).toBe(false);
  });

  it('has the run write them as read with --keep-contact-points, anonymized or not', () => {
    for (const extra of [[], ['--anonymize']]) {
      const args = parseArgs(argv('--keep-contact-points', ...extra));

      expect(args.keepContactPoints).toBe(true);
      expect(executeOptions(args, graph, []).keepContactPoints).toBe(true);
    }
  });

  it('says how many values of which fields went neutralized, or would on a dry run', () => {
    const report = {
      neutralized: true,
      fields: [
        { objectApiName: 'Contact', field: 'Email', kind: 'email' as const, values: 3 },
        { objectApiName: 'Contact', field: 'SMS_Number__c', kind: 'phone' as const, values: 2 },
      ],
      values: 5,
    };

    expect(contactPointLines(report, false)).toEqual([
      'contact points: 5 value(s) in 2 field(s) neutralized — emails under .invalid, phone ' +
        'numbers in a fictional range',
      '  Contact.Email  3',
      '  Contact.SMS_Number__c  2',
    ]);
    expect(contactPointLines(report, true)[0]).toContain(
      'would be neutralized (dry run, nothing written)',
    );
  });

  it('says how many phone numbers went empty once the fictional numbers ran out', () => {
    const lines = contactPointLines(
      {
        neutralized: true,
        fields: [{ objectApiName: 'Contact', field: 'Phone', kind: 'phone' as const, values: 3 }],
        values: 3,
        numbersExhausted: 2,
      },
      false,
    );

    expect(lines.at(-1)).toBe(
      '  2 phone number(s) left out, their field empty: the 10 000 fictional numbers were all ' +
        'given to other numbers of the run',
    );
  });

  it('says the rows a format rule of the target refused under the first form, written under another or without the field', () => {
    const lines = contactPointLines(
      {
        neutralized: true,
        fields: [{ objectApiName: 'Contact', field: 'Phone', kind: 'phone' as const, values: 3 }],
        values: 3,
        refusedForms: [
          {
            objectApiName: 'Contact',
            field: 'Phone',
            kind: 'phone' as const,
            otherForm: 2,
            withoutField: 1,
          },
        ],
      },
      false,
    );

    expect(lines.slice(-2)).toEqual([
      '  refused by the target under the first form, written under another that reaches no one, ' +
        'or without the field once every form was refused:',
      '    Contact.Phone  2 as a number kept for fiction, in another layout, 1 without it',
    ]);
  });

  it('says the records went with their own addresses and numbers under --keep-contact-points', () => {
    expect(contactPointLines({ neutralized: false, fields: [], values: 0 }, false)).toEqual([
      "contact points: written as read (--keep-contact-points): the target's flows and email " +
        'alerts may reach the people the records name',
    ]);
  });
});

describe('sandforge-clone describes', () => {
  describe('describeOnce', () => {
    const account = { name: 'Account' } as DescribeSObjectResult;

    it('asks an org for an object once, and shares the answer still to come', async () => {
      const describe = vi.fn(async () => account);
      const described = describeOnce(describe);

      const answers = await Promise.all([
        described('SRC', 'Account'),
        described('SRC', 'Account'),
        described('TGT', 'Account'),
      ]);
      await described('SRC', 'Account');

      expect(answers).toEqual([account, account, account]);
      expect(describe.mock.calls).toEqual([
        ['SRC', 'Account'],
        ['TGT', 'Account'],
      ]);
    });

    it('asks again for a describe that failed', async () => {
      const describe = vi
        .fn<(orgId: string, objectName: string) => Promise<DescribeSObjectResult>>()
        .mockRejectedValueOnce(new Error('ECONNRESET'))
        .mockResolvedValue(account);
      const described = describeOnce(describe);

      await expect(described('SRC', 'Account')).rejects.toThrow('ECONNRESET');
      await expect(described('SRC', 'Account')).resolves.toBe(account);
      expect(describe).toHaveBeenCalledTimes(2);
    });
  });

  describe('of a run', () => {
    const ACCOUNT = '001000000000001AAA';
    /** An object as both fake orgs describe it. */
    const object = (
      name: string,
      keyPrefix: string,
      fields: Array<Record<string, unknown>>,
      childRelationships: Array<Record<string, unknown>> = [],
    ) =>
      ({
        name,
        keyPrefix,
        createable: true,
        recordTypeInfos: [],
        childRelationships,
        fields: [
          { name: 'Id', type: 'id', createable: false, nillable: false },
          ...fields.map((f) => ({ type: 'string', createable: true, nillable: true, ...f })),
        ].map((f) => ({ referenceTo: [], relationshipName: null, cascadeDelete: false, ...f })),
      }) as unknown as DescribeSObjectResult;
    const DESCRIBES: Record<string, DescribeSObjectResult> = {
      Account: object(
        'Account',
        '001',
        [{ name: 'Name' }],
        [{ childSObject: 'Contact', field: 'AccountId', relationshipName: 'Contacts' }],
      ),
      Contact: object('Contact', '003', [
        { name: 'LastName' },
        { name: 'AccountId', type: 'reference', referenceTo: ['Account'] },
      ]),
    };
    const ROWS: Record<string, FakeRow[]> = {
      Account: [{ Id: ACCOUNT, Name: 'Acme' }],
      Contact: [{ Id: '003000000000001AAA', LastName: 'Key', AccountId: ACCOUNT }],
    };

    /** The id of the org the fake target says it is. */
    const TARGET_ORG = '00D000000000002AAA';

    /**
     * The queries of the read of the target's automation over the regular
     * API, which says its own requests and counts none among the run's.
     */
    const AUTOMATION_READ =
      / FROM (FlowDefinitionView|DuplicateRule|AssignmentRule|UserSetupEntityAccess|FlowVariableView|EntityDefinition) /;

    /**
     * An org holding an account and its contact, the objects it was asked to
     * describe and the records written to it. Its Organization record says it
     * is a sandbox, unless `sandbox` says otherwise.
     */
    function fakeOrg({ id = TARGET_ORG, sandbox = true }: { id?: string; sandbox?: boolean } = {}) {
      const asked: string[] = [];
      const written: Array<Record<string, unknown>> = [];
      const upserted: Array<{ name: string; field: string; rows: number }> = [];
      const conn = {
        sobject: (name: string) => ({
          upsert: async (records: Array<Record<string, unknown>>, field: string) => {
            upserted.push({ name, field, rows: records.length });
            const prefix = String(DESCRIBES[name]?.keyPrefix);
            return records.map((_, i) => ({
              id: `${prefix}00000000080${i}AAA`,
              success: true,
              created: true,
              errors: [],
            }));
          },
          describe: async () => {
            asked.push(name);
            return DESCRIBES[name];
          },
          create: async (records: Array<Record<string, unknown>>) => {
            written.push(...records);
            const prefix = String(DESCRIBES[name]?.keyPrefix);
            return records.map((_, i) => ({
              id: `${prefix}00000000090${i}AAA`,
              success: true,
              errors: [],
            }));
          },
        }),
        // jsforce's cache, which the describe of the object filled.
        describe$: async (name: string) => DESCRIBES[name],
        describeGlobal: async () => ({
          sobjects: Object.values(DESCRIBES).map(({ name, keyPrefix }) => ({ name, keyPrefix })),
        }),
        query: async (soql: string) => {
          if (soql === 'SELECT Id, IsSandbox FROM Organization LIMIT 1') {
            return { totalSize: 1, records: [{ Id: id, IsSandbox: sandbox }] };
          }
          const counted = /^SELECT COUNT\(\) FROM (\w+)$/.exec(soql);
          if (counted) return { totalSize: (ROWS[counted[1]] ?? []).length, records: [] };
          if (soql.includes(' FROM RecordType ')) return { totalSize: 0, records: [] };
          // No flow runs on its objects, and no trigger: a run need not be
          // told to go on regardless.
          if (soql.includes(' FROM FlowDefinitionView ')) return { totalSize: 0, records: [] };
          const records = selectRows(ROWS, soql);
          return { totalSize: records.length, records };
        },
        tooling: {
          query: async (soql: string) => noFieldClassified(soql),
          queryMore: async () => ({ totalSize: 0, done: true, records: [] }),
        },
        // Where a real connection sends every call, which the run counts.
        // These methods answer without it, and the limits it is asked for
        // say nothing of the data storage.
        request: async () => ({}),
      };
      return { conn: conn as unknown as Connection, asked, written, upserted };
    }

    let realLoadOrg: typeof loadOrg;
    let realMakeConn: typeof makeConn;
    let printed: string[];

    beforeEach(async () => {
      ({ loadOrg: realLoadOrg, makeConn: realMakeConn } =
        await vi.importActual<typeof import('./sfSession.js')>('./sfSession.js'));
      printed = [];
      vi.spyOn(console, 'log').mockImplementation((line: unknown) => {
        printed.push(String(line));
      });
      vi.spyOn(process, 'exit').mockImplementation((code?: string | number | null) => {
        throw new ExitCalled(typeof code === 'number' ? code : undefined);
      });
    });

    afterEach(() => {
      vi.mocked(loadOrg).mockImplementation(realLoadOrg);
      vi.mocked(makeConn).mockImplementation(realMakeConn);
      vi.restoreAllMocks();
    });

    it('asks each org to describe an object once, whichever steps of the run read it', async () => {
      // Discovery, the catalog step and each object's read described the
      // same objects of the source again: three requests an object on a dry
      // run, where the extension, which caches its describes, sent one.
      const orgs = { SRC: fakeOrg(), TGT: fakeOrg() };
      vi.mocked(loadOrg).mockImplementation(async (alias) => ({
        alias,
        username: '',
        instanceUrl: `https://${alias.toLowerCase()}.example.com`,
        accessToken: 'token',
      }));
      vi.mocked(makeConn).mockImplementation((org) => orgs[org.alias as keyof typeof orgs].conn);

      expect(await run(argv('--dry-run', '--skip-preflight'))).toBeUndefined();

      expect(printed).toContain('  [dry-run] Contact: 1 record(s) would be inserted');
      expect(orgs.SRC.asked.sort()).toEqual(['Account', 'Contact']);
      expect(orgs.TGT.asked.sort()).toEqual(['Account', 'Contact']);
    });

    /** Both fake orgs answering for the aliases of `argv`; the target a sandbox unless told. */
    function withFakeOrgs({ targetSandbox = true }: { targetSandbox?: boolean } = {}) {
      const orgs = {
        SRC: fakeOrg({ id: '00D000000000001AAA' }),
        TGT: fakeOrg({ sandbox: targetSandbox }),
      };
      vi.mocked(loadOrg).mockImplementation(async (alias) => ({
        alias,
        username: '',
        instanceUrl: `https://${alias.toLowerCase()}.example.com`,
        accessToken: 'token',
      }));
      vi.mocked(makeConn).mockImplementation((org) => orgs[org.alias as keyof typeof orgs].conn);
      return orgs;
    }

    it('counts the record types it reads for the run among the calls the run made, as the extension does', async () => {
      // The extension adds the record types it reads before the run to the
      // calls it says the run made. The command counted from the executor's
      // start: "calls: 2" of a run that read both orgs' record types as well.
      // Discovery's counts and the preflight's are the run's in neither.
      const orgs = withFakeOrgs();
      const sent: string[] = [];
      for (const { conn } of Object.values(orgs)) {
        const fake = conn as unknown as {
          query: (soql: string) => Promise<unknown>;
          request: (request: unknown) => Promise<unknown>;
        };
        const answer = fake.query;
        // As on a real connection: a query goes out through `request`, where
        // the command counts what it sends.
        fake.query = async (soql: string) => {
          sent.push(soql);
          await fake.request(soql);
          return answer(soql);
        };
      }

      expect(await run(argv('--dry-run'))).toBeUndefined();

      const recordTypes = sent.filter((soql) => soql.includes(' FROM RecordType '));
      // The read of the target's automation says its own requests, as
      // discovery's counts are not the run's either.
      // Nor is the read of how the source is read, made before the run, nor
      // the Organization record of either org: the target's, which a dry run
      // reads as the real run does, to type it, and the source's, which says
      // whether the run anonymizes.
      const reads = sent.filter(
        (soql) =>
          !soql.startsWith('SELECT COUNT()') &&
          !soql.includes(' FROM RecordType ') &&
          !AUTOMATION_READ.test(soql) &&
          soql !== READ_AS_SOQL &&
          !soql.includes(' FROM Organization '),
      );
      expect(recordTypes).toHaveLength(2);
      expect(reads.length).toBeGreaterThan(0);
      expect(sent.length).toBeGreaterThan(recordTypes.length + reads.length);
      // And the target's limits, read once every row is in hand, then again
      // for its daily API requests, which an answer without its storage
      // does not give.
      expect(printed).toContain(
        `calls:   ${recordTypes.length + reads.length + 2} (requests the run sent to both orgs)`,
      );
    });

    it('reads every page of the record types, and counts each among the calls the run made', async () => {
      // The page after the first is a request of its own: read, it is one of
      // the run's calls, as the extension counts it.
      const orgs = withFakeOrgs();
      const NEXT = '/services/data/v66.0/query/01g000000000001-2000';
      const sent: string[] = [];
      for (const [alias, { conn }] of Object.entries(orgs)) {
        const fake = conn as unknown as {
          query: (soql: string) => Promise<unknown>;
          queryMore: (url: string) => Promise<unknown>;
          request: (request: unknown) => Promise<unknown>;
        };
        const answer = fake.query;
        /** A record type of `object` in this org, fake Id and all. */
        const recordType = (object: string, suffix: string) => ({
          Id: `012000000000${alias}${suffix}`,
          Name: 'Business',
          DeveloperName: 'Business',
          SobjectType: object,
        });
        // As on a real connection: a query and each page after it go out
        // through `request`, where the command counts what it sends.
        fake.query = async (soql: string) => {
          sent.push(soql);
          await fake.request(soql);
          if (!soql.includes(' FROM RecordType ')) return answer(soql);
          return {
            totalSize: 2,
            done: false,
            nextRecordsUrl: NEXT,
            records: [recordType('Account', 'A')],
          };
        };
        fake.queryMore = async (url: string) => {
          sent.push(url);
          await fake.request(url);
          return { totalSize: 2, done: true, records: [recordType('Contact', 'C')] };
        };
      }

      expect(await run(argv('--dry-run'))).toBeUndefined();

      const recordTypes = sent.filter(
        (asked) => asked.includes(' FROM RecordType ') || asked === NEXT,
      );
      const reads = sent.filter(
        (asked) =>
          !asked.startsWith('SELECT COUNT()') &&
          !asked.includes(' FROM RecordType ') &&
          !AUTOMATION_READ.test(asked) &&
          asked !== READ_AS_SOQL &&
          !asked.includes(' FROM Organization ') &&
          asked !== NEXT,
      );
      expect(recordTypes).toHaveLength(4);
      expect(printed).toContain('record-types: 2 mappings');
      // And the target's limits, read once every row is in hand, then again
      // for its daily API requests, which an answer without its storage
      // does not give.
      expect(printed).toContain(
        `calls:   ${recordTypes.length + reads.length + 2} (requests the run sent to both orgs)`,
      );
    });

    it('reads every page of a query, not the first alone', async () => {
      // A query answers with 2 000 records at most and a cursor to the rest:
      // the command read the first page and cloned a bigger scope short.
      const orgs = withFakeOrgs();
      const source = orgs.SRC.conn as unknown as {
        query: (soql: string) => Promise<unknown>;
        queryMore: (url: string) => Promise<unknown>;
      };
      const firstPage = source.query;
      const nextContact = { Id: '003000000000002AAA', LastName: 'Second', AccountId: ACCOUNT };
      source.query = async (soql: string) => {
        const page = (await firstPage(soql)) as { totalSize: number; records: FakeRow[] };
        if (!/^SELECT (?!COUNT\(\)).* FROM Contact\b/.test(soql)) return page;
        return { ...page, done: false, nextRecordsUrl: '/query/next-contacts' };
      };
      source.queryMore = async (url: string) => {
        expect(url).toBe('/query/next-contacts');
        return { totalSize: 2, done: true, records: [nextContact] };
      };

      expect(await run(argv('--dry-run', '--skip-preflight'))).toBeUndefined();

      expect(printed).toContain('  [dry-run] Contact: 2 record(s) would be inserted');
    });

    it('leaves out an object --exclude-object names, and says so where it prints the others', async () => {
      withFakeOrgs();

      expect(
        await run(argv('--dry-run', '--skip-preflight', '--exclude-object', 'Contact')),
      ).toBeUndefined();

      expect(printed).toContain('  Skipped Contact (excluded)');
      expect(printed.some((line) => line.includes('[dry-run] Contact'))).toBe(false);
    });

    it('lists an object --exclude-object names as excluded', async () => {
      withFakeOrgs();

      expect(await run(argv('--list-objects', '--exclude-object', 'Contact'))).toBeUndefined();

      expect(printed.join('\n')).toMatch(/Contact\s+1\s+depth 1\s+\(excluded\)/);
    });

    /** The line that opens what --upsert matches the target's records by. */
    const UPSERT_KEYS =
      'upsert keys: --upsert matches the records of TGT by these external ids, of each object ' +
      'one every row of a page holds a value of, each value once; a page none fits is inserted';

    describe('with --upsert by an email external id', () => {
      /** The contact's describe, with an email external id an upsert matches by. */
      const keyed = object('Contact', '003', [
        { name: 'LastName' },
        { name: 'AccountId', type: 'reference', referenceTo: ['Account'] },
        { name: 'Login_Email__c', type: 'email', externalId: true },
      ]);
      let plain: DescribeSObjectResult;
      beforeEach(() => {
        plain = DESCRIBES.Contact;
        DESCRIBES.Contact = keyed;
        ROWS.Contact[0].Login_Email__c = 'key@example.com';
      });
      afterEach(() => {
        DESCRIBES.Contact = plain;
        delete ROWS.Contact[0].Login_Email__c;
      });

      it('upserts the records by their external id, where every --upsert run inserted', async () => {
        // The command's describe never said which fields were external ids,
        // so no key was ever found and --upsert wrote plain inserts.
        const orgs = withFakeOrgs();

        expect(
          await run(argv('--skip-preflight', '--upsert', '--accept-automation')),
        ).toBeUndefined();

        expect(orgs.TGT.upserted).toEqual([{ name: 'Contact', field: 'Login_Email__c', rows: 1 }]);
      });

      it('says before the run that the key goes neutralized and matches no copy holding the real address', async () => {
        withFakeOrgs();

        expect(await run(argv('--dry-run', '--skip-preflight', '--upsert'))).toBeUndefined();

        const at = printed.findIndex((line) => line.startsWith('upsert keys: '));
        expect(printed.slice(at, at + 3)).toEqual([
          UPSERT_KEYS,
          '  Contact.Login_Email__c (email, written neutralized)',
          '  a key written neutralized (emails under .invalid, phone numbers in a fictional ' +
            'range) matches no record of TGT holding the real address or number, and the run ' +
            'creates another beside it; one an earlier run wrote neutralized is matched. ' +
            '--keep-contact-points matches the real ones',
        ]);
        expect(at).toBeLessThan(printed.indexOf('record-type mapping…'));
      });

      it('hands the key to a CI job in the JSON summary', async () => {
        withFakeOrgs();
        let stdout = '';
        vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
          stdout += String(chunk);
          return true;
        });
        vi.spyOn(console, 'error').mockImplementation(() => undefined);

        expect(
          await run(argv('--dry-run', '--skip-preflight', '--upsert', '--json')),
        ).toBeUndefined();

        expect((JSON.parse(stdout) as Record<string, unknown>).neutralizedUpsertKeys).toEqual([
          { objectApiName: 'Contact', field: 'Login_Email__c', kind: 'email' },
        ]);
      });

      it('names the key as any other with --keep-contact-points, which writes it as read', async () => {
        withFakeOrgs();

        expect(
          await run(argv('--dry-run', '--skip-preflight', '--upsert', '--keep-contact-points')),
        ).toBeUndefined();

        const at = printed.findIndex((line) => line.startsWith('upsert keys: '));
        expect(printed.slice(at, at + 2)).toEqual([UPSERT_KEYS, '  Contact.Login_Email__c']);
        expect(printed.some((line) => line.includes('written neutralized'))).toBe(false);
      });

      it('says nothing of it without --upsert', async () => {
        withFakeOrgs();

        expect(await run(argv('--dry-run', '--skip-preflight'))).toBeUndefined();

        expect(printed.some((line) => line.startsWith('upsert keys: '))).toBe(false);
      });
    });

    describe('with --upsert by an external id that holds no contact point', () => {
      /** The contact's describe, with a legacy id an upsert matches by, written as read. */
      const keyed = object('Contact', '003', [
        { name: 'LastName' },
        { name: 'AccountId', type: 'reference', referenceTo: ['Account'] },
        { name: 'Legacy_Id__c', externalId: true },
      ]);
      let plain: DescribeSObjectResult;
      beforeEach(() => {
        plain = DESCRIBES.Contact;
        DESCRIBES.Contact = keyed;
        ROWS.Contact[0].Legacy_Id__c = 'L-1';
      });
      afterEach(() => {
        DESCRIBES.Contact = plain;
        delete ROWS.Contact[0].Legacy_Id__c;
      });

      it.each([
        [
          'the run leaves it out',
          ['--exclude', 'Contact.Legacy_Id__c'],
          false,
          '  Contact.Legacy_Id__c: left out of the records the run writes',
        ],
        [
          'the run writes it under another name',
          ['--map', 'Contact.Legacy_Id__c=Other_Key__c'],
          false,
          '  Contact.Legacy_Id__c: written as Other_Key__c (--map), which the run matches by ' +
            'under neither name',
        ],
        [
          'the target holds no such field',
          [],
          true,
          '  Contact.Legacy_Id__c: TGT holds no such field the run may set',
        ],
      ])(
        'names no key the run will not take, and says why: %s',
        async (_case, extra, targetLacksIt, why) => {
          // It was said "--upsert matches the records of TGT by" it, and the
          // run inserted the contact beside the one the target held.
          const orgs = withFakeOrgs();
          if (targetLacksIt) {
            const bare = {
              ...keyed,
              fields: keyed.fields.filter((field) => field.name !== 'Legacy_Id__c'),
            };
            const target = orgs.TGT.conn as unknown as {
              sobject: (name: string) => Record<string, unknown>;
              describe$: (name: string) => Promise<unknown>;
            };
            const sobject = target.sobject;
            target.sobject = (name: string) => ({
              ...sobject(name),
              describe: async () => (name === 'Contact' ? bare : DESCRIBES[name]),
            });
            target.describe$ = async (name: string) =>
              name === 'Contact' ? bare : DESCRIBES[name];
          }
          printed = [];

          expect(
            await run(argv('--skip-preflight', '--upsert', '--accept-automation', ...extra)),
          ).toBeUndefined();

          const at = printed.findIndex((line) => line.startsWith('upsert keys'));
          expect(printed.slice(at, at + 3)).toEqual([
            'upsert keys: none --upsert can match the records of TGT by: every record is inserted',
            'upsert keys set aside, by which no record of TGT is matched:',
            why,
          ]);
          expect(printed).not.toContain(UPSERT_KEYS);
          // Positive control of the words: the writer took no key, and inserted.
          expect(orgs.TGT.upserted).toEqual([]);
        },
      );

      it('says every record inserted in a dry run’s summary when no key is left', async () => {
        withFakeOrgs();
        printed = [];

        expect(
          await run(
            argv('--dry-run', '--skip-preflight', '--upsert', '--exclude', 'Contact.Legacy_Id__c'),
          ),
        ).toBeUndefined();

        // It said "would be upserted" under a line that said every record inserted.
        expect(printed).toContain('would be inserted: 2 (dry run, nothing written)');
        expect(printed.some((line) => line.startsWith('would be upserted'))).toBe(false);
      });

      describe('and a second one --map writes the first under', () => {
        /** The contact with a second external id, which --map can write the legacy id under. */
        const twoKeys = object('Contact', '003', [
          { name: 'LastName' },
          { name: 'AccountId', type: 'reference', referenceTo: ['Account'] },
          { name: 'Legacy_Id__c', externalId: true },
          { name: 'Other_Key__c', externalId: true },
        ]);
        let one: DescribeSObjectResult;
        beforeEach(() => {
          one = DESCRIBES.Contact;
          DESCRIBES.Contact = twoKeys;
          ROWS.Contact[0].Other_Key__c = 'O-1';
        });
        afterEach(() => {
          DESCRIBES.Contact = one;
          delete ROWS.Contact[0].Other_Key__c;
        });

        it.each([
          ['its own values left out', ['--exclude', 'Contact.Other_Key__c']],
          ['its own values kept', []],
        ])(
          'names that name as the key the run matches by, never left out nor inserted: %s',
          async (_case, extra) => {
            // The line said every record inserted and the name left out, and
            // the run upserted by it, the legacy id written under it.
            const orgs = withFakeOrgs();
            printed = [];

            expect(
              await run(
                argv(
                  '--skip-preflight',
                  '--upsert',
                  '--accept-automation',
                  '--map',
                  'Contact.Legacy_Id__c=Other_Key__c',
                  ...extra,
                ),
              ),
            ).toBeUndefined();

            const at = printed.findIndex((line) => line.startsWith('upsert keys'));
            expect(printed.slice(at, at + 2)).toEqual([
              UPSERT_KEYS,
              '  Contact.Other_Key__c (where --map writes Legacy_Id__c)',
            ]);
            const said = printed.join('\n');
            expect(said).not.toContain('every record is inserted');
            expect(said).not.toContain('left out of the records the run writes');
            expect(said).not.toContain('under neither name');
            expect(orgs.TGT.upserted).toEqual([
              { name: 'Contact', field: 'Other_Key__c', rows: 1 },
            ]);
          },
        );

        it('names both keys --map swaps, the run matching by one, never every record inserted', async () => {
          const swap = [
            '--map',
            'Contact.Legacy_Id__c=Other_Key__c',
            '--map',
            'Contact.Other_Key__c=Legacy_Id__c',
          ];
          const orgs = withFakeOrgs();
          printed = [];
          expect(
            await run(argv('--skip-preflight', '--upsert', '--accept-automation', ...swap)),
          ).toBeUndefined();

          const at = printed.findIndex((line) => line.startsWith('upsert keys'));
          expect(printed.slice(at, at + 3)).toEqual([
            UPSERT_KEYS,
            '  Contact.Legacy_Id__c (where --map writes Other_Key__c)',
            '  Contact.Other_Key__c (where --map writes Legacy_Id__c)',
          ]);
          expect(printed.join('\n')).not.toContain('every record is inserted');
          expect(orgs.TGT.upserted).toEqual([{ name: 'Contact', field: 'Legacy_Id__c', rows: 1 }]);

          withFakeOrgs();
          printed = [];
          expect(
            await run(argv('--dry-run', '--skip-preflight', '--upsert', ...swap)),
          ).toBeUndefined();
          expect(printed.some((line) => line.startsWith('would be upserted'))).toBe(true);
          expect(printed.some((line) => line.startsWith('would be inserted:'))).toBe(false);
          // The line of the object as it is read, as the one that ends it.
          const ofTheContact = printed.filter((line) => /\bContact: \d/.test(line));
          expect(ofTheContact.length).toBeGreaterThan(1);
          for (const line of ofTheContact)
            expect(line).toContain('would be upserted on Legacy_Id__c');
        });

        it('names no key where both names are left out, the run inserting', async () => {
          const orgs = withFakeOrgs();
          printed = [];
          expect(
            await run(
              argv(
                '--skip-preflight',
                '--upsert',
                '--accept-automation',
                '--map',
                'Contact.Legacy_Id__c=Other_Key__c',
                '--exclude',
                'Contact.Legacy_Id__c',
                '--exclude',
                'Contact.Other_Key__c',
              ),
            ),
          ).toBeUndefined();

          expect(printed).toContain(
            'upsert keys: none --upsert can match the records of TGT by: every record is inserted',
          );
          expect(orgs.TGT.upserted).toEqual([]);
        });
      });

      it('names before the run the key it takes as it is, object and field, a dry run as a run', async () => {
        // Only a key written neutralized was named: a run that upserted by
        // this one said nothing of what matched the target's records.
        for (const extra of [['--dry-run'], ['--accept-automation']]) {
          const orgs = withFakeOrgs();
          printed = [];

          expect(await run(argv('--skip-preflight', '--upsert', ...extra))).toBeUndefined();

          const at = printed.findIndex((line) => line.startsWith('upsert keys: '));
          expect(printed.slice(at, at + 2), extra.join(' ')).toEqual([
            UPSERT_KEYS,
            '  Contact.Legacy_Id__c',
          ]);
          expect(printed[at + 2] ?? '').not.toMatch(/^ {2}\S/);
          if (extra[0] === '--dry-run') {
            // The summary of the dry run says the contact goes in by the key, the account inserted.
            expect(printed).toContain(
              'would be upserted (inserted, or updated where the target holds the value): 1, ' +
                'would be inserted: 1 (dry run, nothing written)',
            );
            expect(printed.some((line) => line.startsWith('would be inserted:'))).toBe(false);
          }
          if (extra[0] === '--accept-automation') {
            // The key the writer took, the one the line named.
            expect(orgs.TGT.upserted).toEqual([
              { name: 'Contact', field: 'Legacy_Id__c', rows: 1 },
            ]);
          }
        }
      });
    });

    it("writes a record type's default in place of a value it does not keep, read once from the target's UI API", async () => {
      // "Hot" is active in the target, and not kept by the record type the
      // account goes in with there: written as read, the account is refused.
      const SOURCE_RETAIL = '012000000000001AAA';
      const TARGET_RETAIL = '012000000000101AAA';
      const account = object('Account', '001', [
        { name: 'Name' },
        {
          name: 'RecordTypeId',
          type: 'reference',
          referenceTo: ['RecordType'],
          relationshipName: 'RecordType',
        },
        {
          name: 'Rating__c',
          type: 'picklist',
          restrictedPicklist: true,
          picklistValues: [
            { value: 'Hot', active: true },
            { value: 'Cold', active: true },
          ],
        },
      ]);
      const rows: Record<string, FakeRow[]> = {
        Account: [{ Id: ACCOUNT, Name: 'Acme', RecordTypeId: SOURCE_RETAIL, Rating__c: 'Hot' }],
      };
      const written: Array<Record<string, unknown>> = [];
      const asked: string[] = [];
      const typedOrg = (recordTypeId: string) =>
        ({
          version: '66.0',
          sobject: () => ({
            describe: async () => account,
            create: async (records: Array<Record<string, unknown>>) => {
              written.push(...records);
              return records.map(() => ({ id: '001000000000901AAA', success: true, errors: [] }));
            },
          }),
          describe$: async () => account,
          describeGlobal: async () => ({ sobjects: [{ name: 'Account', keyPrefix: '001' }] }),
          query: async (soql: string) => {
            if (soql === 'SELECT Id, IsSandbox FROM Organization LIMIT 1') {
              return { totalSize: 1, done: true, records: [{ Id: TARGET_ORG, IsSandbox: true }] };
            }
            if (soql.includes(' FROM RecordType ')) {
              const records = [
                {
                  Id: recordTypeId,
                  Name: 'Retail',
                  DeveloperName: 'Retail',
                  SobjectType: 'Account',
                },
              ];
              return { totalSize: 1, done: true, records };
            }
            const counted = /^SELECT COUNT\(\) FROM (\w+)$/.exec(soql);
            if (counted) return { totalSize: (rows[counted[1]] ?? []).length, records: [] };
            // No flow and no trigger of the target fires as the account goes in.
            if (soql.includes(' FROM FlowDefinitionView ')) {
              return { totalSize: 0, done: true, records: [] };
            }
            const records = selectRows(rows, soql);
            return { totalSize: records.length, done: true, records };
          },
          tooling: {
            query: async (soql: string) => noFieldClassified(soql),
            queryMore: async () => ({ totalSize: 0, done: true, records: [] }),
          },
          request: async (url: unknown) => {
            if (typeof url === 'string' && url.includes('/ui-api/')) {
              asked.push(url);
              return {
                picklistFieldValues: {
                  Rating__c: {
                    controllerValues: {},
                    defaultValue: { value: 'Cold', validFor: [] },
                    values: [{ value: 'Cold', validFor: [] }],
                  },
                },
              };
            }
            return {};
          },
        }) as unknown as Connection;
      const orgs = { SRC: typedOrg(SOURCE_RETAIL), TGT: typedOrg(TARGET_RETAIL) };
      vi.mocked(loadOrg).mockImplementation(async (alias) => ({
        alias,
        username: '',
        instanceUrl: `https://${alias.toLowerCase()}.example.com`,
        accessToken: 'token',
      }));
      vi.mocked(makeConn).mockImplementation((org) => orgs[org.alias as keyof typeof orgs]);

      expect(await run(argv('--skip-preflight'))).toBeUndefined();

      expect(asked).toEqual([
        `/services/data/v66.0/ui-api/object-info/Account/picklist-values/${TARGET_RETAIL}`,
      ]);
      expect(written).toEqual([{ Name: 'Acme', RecordTypeId: TARGET_RETAIL, Rating__c: 'Cold' }]);
      expect(printed).toContain(
        '  Completed Account: 1 succeeded, 0 failed, picklist values not written as read: ' +
          'Rating__c on 1 row: "Hot" not allowed for record type Retail, replaced by "Cold", ' +
          'the default of record type Retail',
      );
      expect(printed).toContain('picklist values not written as read (1 object(s)):');
    });

    it('refuses to leave out the object of the record to clone, before reading a row', async () => {
      const stderr: string[] = [];
      vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
        stderr.push(String(chunk));
        return true;
      });
      withFakeOrgs();

      expect(await run(argv('--dry-run', '--exclude-object', 'Account'))).toBe(2);

      expect(stderr.join('')).toContain(
        '--exclude-object Account: the record to clone is of this object, and nothing would be',
      );
      expect(printed.some((line) => line.includes('executing'))).toBe(false);
    });

    /** What the run writes to stdout and to stderr, chunk by chunk, from here on. */
    function captureStreams() {
      const stdout: string[] = [];
      const stderr: string[] = [];
      vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
        stdout.push(String(chunk));
        return true;
      });
      vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
        stderr.push(String(chunk));
        return true;
      });
      vi.spyOn(console, 'error').mockImplementation((line: unknown) => {
        stderr.push(`${String(line)}\n`);
      });
      return { stdout, stderr };
    }

    it('prints the JSON summary alone on stdout under --json, and every other line on stderr', async () => {
      // A CI job saves stdout to a file and parses it: the banner, the
      // discovery and preflight lines and "executing…" came in front of the
      // JSON, and no parser read it.
      withFakeOrgs();
      const { stdout, stderr } = captureStreams();

      expect(await run(argv('--dry-run', '--json'))).toBeUndefined();

      // console.log writes to stdout: nothing went through it.
      expect(printed).toEqual([]);
      expect(JSON.parse(stdout.join(''))).toMatchObject({ tool: 'sandforge-clone', dryRun: true });
      const said = stderr.join('');
      expect(said).toContain('sandforge clone  SRC -> TGT  record=001000000000001AAA');
      expect(said).toContain('discovery…');
      expect(said).toContain('preflight (target row counts)…');
      expect(said).toContain('executing… (DRY-RUN)');
      expect(said).toContain('  [dry-run] Contact: 1 record(s) would be inserted');
    });

    it('says before the run what becomes of the contact points, and in the JSON summary after it', async () => {
      for (const keep of [false, true]) {
        withFakeOrgs();
        const { stdout, stderr } = captureStreams();

        expect(
          await run(argv('--dry-run', '--json', ...(keep ? ['--keep-contact-points'] : []))),
        ).toBeUndefined();

        expect(stderr.join('')).toContain(
          keep
            ? 'contact points: written as read (--keep-contact-points)'
            : 'contact points: neutralized before writing (emails under .invalid, phone numbers in a fictional range)',
        );
        expect(JSON.parse(stdout.join('')).result.contactPoints).toEqual({
          neutralized: !keep,
          fields: [],
          values: 0,
          ...(keep ? {} : { alreadyUnreachable: 0 }),
        });
      }
    });

    it('says what a clone of a record anonymizes, and in which mode, before the run and in the JSON summary', async () => {
      const cases: Array<[string[], Record<string, string>, string, Record<string, unknown>]> = [
        [
          [],
          {},
          'anonymize: off, the personal data copied as SRC holds it',
          {
            anonymize: false,
            anonymizationMode: 'standard',
          },
        ],
        [
          ['--anonymize'],
          {},
          'anonymize: on\n',
          { anonymize: true, anonymizationMode: 'standard' },
        ],
        [
          ['--anonymize-everything'],
          {},
          'anonymize: on, every field SandForge recognizes as personal',
          {
            anonymize: true,
            anonymizationMode: 'everything',
          },
        ],
        [
          [],
          { SANDFORGE_ANONYMIZATION: 'everything' },
          'anonymize: on, every field SandForge recognizes as personal',
          {
            anonymize: true,
            anonymizationMode: 'everything',
          },
        ],
      ];
      for (const [flags, env, line, said] of cases) {
        withFakeOrgs();
        const { stdout, stderr } = captureStreams();
        const held = process.env.SANDFORGE_ANONYMIZATION;
        if (env.SANDFORGE_ANONYMIZATION)
          process.env.SANDFORGE_ANONYMIZATION = env.SANDFORGE_ANONYMIZATION;
        try {
          expect(await run(argv('--dry-run', '--json', ...flags))).toBeUndefined();
        } finally {
          if (held === undefined) delete process.env.SANDFORGE_ANONYMIZATION;
          else process.env.SANDFORGE_ANONYMIZATION = held;
        }

        expect(stderr.join('')).toContain(line);
        expect(JSON.parse(stdout.join(''))).toMatchObject(said);
      }
    });

    it('says how many fields and which a clone anonymizes, per object it writes, more of them in the mode everything', async () => {
      // A dry run said "anonymize: on" and named only the fields the org
      // classifies: which fields went anonymized, and what the mode
      // everything added, a clone into a client's org could not show.
      const ran: Record<string, { said: string; json: Record<string, unknown> }> = {};
      for (const [mode, flags] of [
        ['off', []],
        ['standard', ['--anonymize']],
        ['everything', ['--anonymize-everything']],
      ] as const) {
        withFakeOrgs();
        const { stdout, stderr } = captureStreams();
        expect(await run(argv('--dry-run', '--json', ...flags))).toBeUndefined();
        ran[mode] = { said: stderr.join(''), json: JSON.parse(stdout.join('')) };
      }

      expect(ran.off.said).not.toMatch(/anonymizes \d+ field/);
      expect(ran.off.json).not.toHaveProperty('anonymizedFields');
      const counted = (mode: 'standard' | 'everything') => {
        const fields = ran[mode].json.anonymizedFields as Record<string, string[]>;
        const total = Object.values(fields).reduce((sum, names) => sum + names.length, 0);
        expect(ran[mode].said).toMatch(
          new RegExp(
            `anonymizes ${total} field\\(s\\) of ${Object.keys(fields).length} object\\(s\\) it writes: `,
          ),
        );
        for (const [object, names] of Object.entries(fields))
          expect(ran[mode].said).toContain(`${object} ${names.length}`);
        return { fields, total };
      };
      const standard = counted('standard');
      const everything = counted('everything');
      expect(standard.total).toBeGreaterThan(0);
      expect(everything.total).toBeGreaterThan(standard.total);
      for (const [object, names] of Object.entries(standard.fields))
        expect(everything.fields[object]).toEqual(expect.arrayContaining(names));
      // The short texts no rule names, read in the mode everything alone, and
      // what that reading does not recognize.
      expect(ran.everything.said).toContain(shortTextsLine(false, false));
      expect(ran.standard.said).not.toContain('mode everything');
      // And the names every text is read for: counts, in the lines and the JSON.
      const names = (mode: string) =>
        (ran[mode].json.result as { namesInTexts?: { people: number; companies: number } })
          .namesInTexts;
      expect(names('everything')).toEqual({
        people: expect.any(Number),
        companies: expect.any(Number),
        // The source shows no first name of a contact.
        unread: [{ objectApiName: 'Contact', code: 'INVALID_FIELD' }],
      });
      expect(names('standard')).toBeUndefined();
      withFakeOrgs();
      captureStreams();
      const said = vi.spyOn(console, 'log').mockImplementation(() => undefined);
      expect(await run(argv('--dry-run', '--anonymize-everything'))).toBeUndefined();
      expect(said.mock.calls.flat().join('\n')).toContain(
        `texts it would read for the names of the run: ${names('everything')?.people} people by first and last name`,
      );
      expect(said.mock.calls.flat().join('\n')).toContain(
        'Give them Read access to both (field-level security) before the run',
      );
    });

    it('keeps in the JSON summary the fields --map renamed and those the run anonymized as it wrote, which --verify --values compares', async () => {
      // The summary named the fields under their source names alone, and
      // nothing of a parent the detector anonymized as the run wrote it: the
      // verification compared a field the run never wrote, and read none of
      // that parent's copies.
      const said: Record<string, Record<string, unknown>> = {};
      for (const [name, flags] of [
        ['renamed', ['--anonymize', '--map', 'Contact.LastName=Surname__c']],
        ['anonymized', ['--anonymize']],
        ['off', ['--map', 'Contact.LastName=Surname__c']],
      ] as const) {
        withFakeOrgs();
        const { stdout } = captureStreams();
        expect(await run(argv('--dry-run', '--json', ...flags))).toBeUndefined();
        said[name] = JSON.parse(stdout.join('')) as Record<string, unknown>;
      }

      expect(said.renamed!.fieldMappings).toEqual({ Contact: { LastName: 'Surname__c' } });
      const written = (said.renamed!.result as { anonymizedAsWritten?: unknown })
        .anonymizedAsWritten;
      expect(written).toEqual(
        expect.arrayContaining([
          { objectApiName: 'Contact', fields: expect.arrayContaining(['LastName']) },
        ]),
      );
      expect(said.anonymized).not.toHaveProperty('fieldMappings');
      expect(said.off).not.toHaveProperty('fieldMappings');
      expect(said.off!.result).not.toHaveProperty('anonymizedAsWritten');
    });

    it('keeps in the JSON summary the fields it was told to leave out and to rename, and says when it was told none', async () => {
      const said: unknown[] = [];
      for (const flags of [
        ['--exclude', 'Contact.AccountId', '--map', 'Contact.LastName=Surname__c'],
        [],
      ]) {
        withFakeOrgs();
        const { stdout } = captureStreams();
        expect(await run(argv('--dry-run', '--json', ...flags))).toBeUndefined();
        said.push((JSON.parse(stdout.join('')) as { result: unknown }).result);
      }

      expect(said).toEqual([
        expect.objectContaining({
          fieldExclusions: { Contact: ['AccountId'] },
          fieldMappings: { Contact: { LastName: 'Surname__c' } },
        }),
        expect.objectContaining({ fieldExclusions: {}, fieldMappings: {} }),
      ]);
    });

    it('prints the objects of the graph as JSON alone on stdout under --list-objects --json', async () => {
      // stdout carries the JSON alone under --json, and the listing is not
      // JSON: it went to stderr, and a CI job that saved the objects a clone
      // would reach read an empty file.
      withFakeOrgs();
      const { stdout, stderr } = captureStreams();

      expect(
        await run(argv('--list-objects', '--json', '--exclude-object', 'Contact')),
      ).toBeUndefined();

      expect(printed).toEqual([]);
      expect(JSON.parse(stdout.join(''))).toMatchObject({
        tool: 'sandforge-clone',
        version: 1,
        action: 'list-objects',
        source: 'SRC',
        target: 'TGT',
        record: ACCOUNT,
        graph: { nodes: 2, truncated: false },
        objects: [
          { objectApiName: 'Account', recordCount: 1, depth: 0, included: true },
          { objectApiName: 'Contact', recordCount: 1, depth: 1, included: false },
        ],
      });
      expect(stderr.join('')).toMatch(/objects in the graph \(2\):\n {2}Account\s+1\s+depth 0/);
    });

    it('says in the JSON of --list-objects that discovery stopped at its cap', async () => {
      withFakeOrgs();
      const { stdout } = captureStreams();

      expect(await run(argv('--list-objects', '--json', '--max-nodes', '1'))).toBeUndefined();

      const listing = JSON.parse(stdout.join('')) as {
        graph: { truncated: boolean };
        objects: Array<{ objectApiName: string }>;
      };
      expect(listing.graph.truncated).toBe(true);
      expect(listing.objects.map((o) => o.objectApiName)).toEqual(['Account']);
    });

    it('writes no JSON under --list-objects without --json, only the listing', async () => {
      withFakeOrgs();
      const { stdout } = captureStreams();

      expect(await run(argv('--list-objects'))).toBeUndefined();

      expect(stdout).toEqual([]);
      expect(printed).toContain('\nobjects in the graph (2):');
    });

    it('refuses to clone into a production org before reading a row, and writes nothing', async () => {
      const orgs = withFakeOrgs({ targetSandbox: false });
      const { stderr } = captureStreams();

      expect(await run(argv('--skip-preflight'))).toBe(1);

      expect(stderr.join('')).toContain(
        'TGT is a production org (its Organization record says IsSandbox false, and no ' +
          'edition): sandforge clone writes to sandboxes and Developer Edition orgs only. ' +
          'Nothing was written',
      );
      expect(orgs.TGT.written).toEqual([]);
      // Refused before discovery described anything.
      expect(orgs.SRC.asked).toEqual([]);
      expect(printed.some((line) => line.includes('executing'))).toBe(false);
    });

    it('runs a dry run against a production org, as it only reads', async () => {
      const orgs = withFakeOrgs({ targetSandbox: false });

      expect(await run(argv('--dry-run', '--skip-preflight'))).toBe(1);

      expect(printed).toContain('  [dry-run] Contact: 1 record(s) would be inserted');
      expect(orgs.TGT.written).toEqual([]);
    });

    it("clones into a sandbox, and names the target in its JSON by the org's own id, with when the run ended", async () => {
      // What a removal reads: the org the run wrote to, whatever alias names
      // it by then, and when the run ended, which dates a run whose writes
      // the target did not date.
      const orgs = withFakeOrgs();
      const { stdout } = captureStreams();
      const before = Date.now();

      expect(await run(argv('--skip-preflight', '--json'))).toBeUndefined();

      const summary = JSON.parse(stdout.join('')) as Record<string, unknown>;
      expect(summary).toMatchObject({ dryRun: false, target: 'TGT', targetOrgId: TARGET_ORG });
      const finishedAt = Date.parse(String(summary.finishedAt));
      expect(finishedAt).toBeGreaterThanOrEqual(before);
      expect(finishedAt).toBeLessThanOrEqual(Date.now());
      expect(orgs.TGT.written).toEqual([
        { Name: 'Acme' },
        { LastName: 'Key', AccountId: '001000000000900AAA' },
      ]);
    });
  });
});

describe('sandforge-clone excluded objects', () => {
  const node = (objectApiName: string): ForgeGraphNode => ({
    objectApiName,
    recordCount: 1,
    fieldCount: 5,
    status: 'idle',
    progress: 0,
    included: true,
    piiFields: [],
    anonymizeFields: [],
    level: 0,
    successCount: 0,
    failureCount: 0,
    errors: [],
    createableFieldCount: 4,
    estimatedSizeMB: 0,
    estimatedApiCalls: 1,
    batchStrategy: 'auto',
  });
  const graph: ForgeGraph = {
    nodes: [node('Opportunity'), node('OpportunityLineItem'), node('PricebookEntry')],
    edges: [],
    totalRecords: 3,
    estimatedSizeMB: 0,
    estimatedDurationSeconds: 0,
  };

  it('hands the run every object named, once, whether discovery reached it or not', () => {
    // A price the default cap left out has no node to leave out: the run has
    // to know it by name, or it adds the price past the cap.
    const args = parseArgs(
      argv(
        '--exclude-object',
        'PricebookEntry',
        '--exclude-object',
        'OrderItem',
        '--exclude-object',
        'PricebookEntry',
      ),
    );

    expect(executeOptions(args, graph, []).excludedObjects).toEqual([
      'PricebookEntry',
      'OrderItem',
    ]);
  });

  it('leaves out nothing without the flag', () => {
    expect(executeOptions(parseArgs(argv()), graph, []).excludedObjects).toBeUndefined();
  });
});

describe('sandforge-clone graph line', () => {
  const node = (objectApiName: string, included = true): ForgeGraphNode => ({
    objectApiName,
    recordCount: included ? 1 : 0,
    fieldCount: 5,
    status: 'idle',
    progress: 0,
    included,
    piiFields: [],
    anonymizeFields: [],
    level: 0,
    successCount: 0,
    failureCount: 0,
    errors: [],
    createableFieldCount: 4,
    estimatedSizeMB: 0,
    estimatedApiCalls: 1,
    batchStrategy: 'auto',
  });
  const lookup = (sourceObject: string, targetObject: string) => ({
    sourceObject,
    targetObject,
    relationshipName: `${sourceObject}To${targetObject}`,
    type: 'lookup' as const,
  });
  const wave = (order: number, objectApiNames: string[]) => ({
    order,
    objectApiNames,
    totalRecords: objectApiNames.length,
    estimatedDurationSeconds: 0,
    estimatedApiCalls: 1,
  });
  const plan = {
    waves: [wave(0, ['Account', 'Pricebook2']), wave(1, ['Opportunity'])],
    cycleResolutions: [],
  };

  it('says the cap was raised when the objects discovery reached outnumber it', () => {
    // Four objects at a cap of two: the parents their records cannot be
    // written without took discovery past it. Printed as "4 nodes", the
    // count read as the cap not holding.
    const graph: ForgeGraph = {
      nodes: [node('Opportunity'), node('Account'), node('Pricebook2'), node('Lead', false)],
      edges: [
        lookup('Account', 'Opportunity'),
        lookup('Pricebook2', 'Opportunity'),
        lookup('Campaign', 'Opportunity'),
      ],
      totalRecords: 3,
      estimatedSizeMB: 0,
      estimatedDurationSeconds: 0,
      truncated: true,
    };

    expect(graphLine(graph, plan, 2)).toBe(
      'graph: 4 objects at a cap of 2 (raised for the parents their records cannot be ' +
        'written without), 3 included; 3 lookups, 2 between these objects; 2 waves, 0 cycles ' +
        '(TRUNCATED)',
    );
  });

  it('says a graph its empty tables cut short was cut at the objects examined, not at its cap', () => {
    const graph: ForgeGraph = {
      nodes: [node('Opportunity'), node('Account')],
      edges: [lookup('Account', 'Opportunity')],
      totalRecords: 2,
      estimatedSizeMB: 0,
      estimatedDurationSeconds: 0,
      truncated: true,
      examined: 200,
    };

    expect(graphLine(graph, plan, 50)).toMatch(
      /\(TRUNCATED\) at the 200 objects it had examined, empty ones included, the most for this cap$/,
    );
  });

  it('says the cap alone when discovery stayed within it', () => {
    const graph: ForgeGraph = {
      nodes: [node('Opportunity'), node('Account')],
      edges: [lookup('Account', 'Opportunity')],
      totalRecords: 2,
      estimatedSizeMB: 0,
      estimatedDurationSeconds: 0,
    };

    expect(graphLine(graph, plan, 50)).toBe(
      'graph: 2 objects at a cap of 50, 2 included; 1 lookups, 1 between these objects; ' +
        '2 waves, 0 cycles',
    );
  });

  it('counts the empty tables apart: they take no place under the cap, which they do not raise', () => {
    const empty = (objectApiName: string): ForgeGraphNode => ({
      ...node(objectApiName, false),
      level: 1,
    });
    const graph: ForgeGraph = {
      nodes: [node('Opportunity'), node('Account'), empty('Lead'), empty('Campaign')],
      edges: [lookup('Account', 'Opportunity')],
      totalRecords: 2,
      estimatedSizeMB: 0,
      estimatedDurationSeconds: 0,
    };

    expect(graphLine(graph, plan, 2)).toBe(
      'graph: 4 objects at a cap of 2 (2 empty, taking no place under it), 2 included; ' +
        '1 lookups, 1 between these objects; 2 waves, 0 cycles',
    );
  });

  it('says the objects the source would not count, so that every object of the graph is accounted for', () => {
    // 78 objects, 69 empty and 6 included: the three left were the tables
    // the source would not count, and nothing said so.
    const unread: ForgeGraphNode = {
      ...node('OutgoingEmail', false),
      level: 1,
      status: 'error',
      errors: ['Record count unavailable: EXTERNAL_OBJECT_UNSUPPORTED_EXCEPTION'],
    };
    const graph: ForgeGraph = {
      nodes: [node('Account'), node('Contact'), { ...node('Lead', false), level: 1 }, unread],
      edges: [lookup('Account', 'Contact')],
      totalRecords: 2,
      estimatedSizeMB: 0,
      estimatedDurationSeconds: 0,
    };

    // Named: "1 not counted" sent the reader to --list-objects to learn which.
    expect(graphLine(graph, plan, 50)).toBe(
      'graph: 4 objects at a cap of 50 (1 empty, taking no place under it), 2 included, ' +
        '1 not counted (OutgoingEmail); 1 lookups, 1 between these objects; 2 waves, 0 cycles',
    );
    expect(graphCounts(graph)).toEqual({ included: 2, emptyTables: 1, notCounted: 1, leftOut: 0 });
    // An object left out by name is none of them.
    expect(
      graphCounts({ nodes: [...graph.nodes, { ...node('Case', false), recordCount: 4 }] }),
    ).toEqual({ included: 2, emptyTables: 1, notCounted: 1, leftOut: 1 });
  });

  it('lists the objects by name, each with its record count, depth and whether it is included', () => {
    const graph: ForgeGraph = {
      nodes: [
        { ...node('Opportunity'), level: 0 },
        { ...node('Lead', false), level: 2 },
        { ...node('Account'), recordCount: 3, level: 1 },
      ],
      edges: [],
      totalRecords: 4,
      estimatedSizeMB: 0,
      estimatedDurationSeconds: 0,
    };

    expect(listedObjects(graph)).toEqual([
      { objectApiName: 'Account', recordCount: 3, depth: 1, included: true },
      { objectApiName: 'Lead', recordCount: 0, depth: 2, included: false },
      { objectApiName: 'Opportunity', recordCount: 1, depth: 0, included: true },
    ]);
  });
});

describe('sandforge-clone files', () => {
  const graph: ForgeGraph = {
    nodes: [],
    edges: [],
    totalRecords: 0,
    estimatedSizeMB: 0,
    estimatedDurationSeconds: 0,
  };

  it('copies no file without --files', () => {
    expect(executeOptions(parseArgs(argv()), graph, []).files).toBeUndefined();
  });

  it('copies files up to ten megabytes each by default', () => {
    expect(executeOptions(parseArgs(argv('--files')), graph, []).files).toEqual({
      maxFileBytes: 10 * 1_048_576,
      acceptedAsIs: false,
    });
  });

  it('takes the size and the acceptance from the command line', () => {
    const args = parseArgs(argv('--anonymize', '--files', '--files-as-is', '--max-file-size', '2'));

    expect(executeOptions(args, graph, []).files).toEqual({
      maxFileBytes: 2 * 1_048_576,
      acceptedAsIs: true,
    });
  });
});

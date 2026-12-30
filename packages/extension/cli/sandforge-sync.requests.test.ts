/**
 * The API requests a run of `sandforge-sync` sends its target, as its
 * `--json` says them (`apiRequests`): what its gate priced the run at and
 * every request the command sent the target, counted as it sent them,
 * through the real orchestrator over a pair of fake orgs whose target takes
 * each call through its own `request`, as jsforce sends each. And, over the
 * same pair, how a run whose read of the source the bound cut ends, and what
 * a run notes for the storage gates of its target.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Connection } from 'jsforce';
import type { ForgeTargetAutomation } from '@sandforge/shared';
import { noFieldClassified } from '../src/test/noFieldClassified.js';

vi.mock('../src/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('./sfSession.js', () => ({
  loadOrg: vi.fn(async (alias: string) => ({
    alias,
    username: `${alias}@example.invalid`,
    accessToken: 'token',
    instanceUrl: 'https://example.invalid',
  })),
  makeConn: vi.fn(),
}));
// What the target runs, as the clone's reader would answer it: nothing that
// sends an email, read in four requests.
const readAutomation = vi.hoisted(() => vi.fn());
vi.mock('./sandforge-clone.js', async (original) => ({
  ...(await original<typeof import('./sandforge-clone.js')>()),
  targetAutomationReader: (conn: { request: (url: string) => Promise<unknown> }) => ({
    read: async (...args: unknown[]) => {
      for (const url of ['/flows', '/triggers', '/processes', '/rules']) await conn.request(url);
      return readAutomation(...args);
    },
  }),
}));

import { makeConn } from './sfSession.js';
import { main, parseArgs, syncApiRequestsJson, syncDryRunVerdict } from './sandforge-sync.js';
import { commandOf } from './invocation.js';
import { wouldWriteLine } from './dryRunVerdict.js';
import { readRunFile } from '../src/modules/sync/SyncRunCreations.js';
import { SyncOrchestrator } from '../src/modules/sync/SyncOrchestrator.js';
import { auditTrailFolderOf, diskAuditTrail } from '../src/modules/audit/diskAuditTrail.js';
import { MovedDates } from '../src/modules/forge/movedDates.js';
import {
  noteStorageBegun,
  noteStorageSaid,
  noteStorageWritten,
  uncountedWritesOf,
} from '../src/modules/forge/storageWritten.js';

const QUIET: ForgeTargetAutomation = {
  objectsRead: ['Account'],
  objects: [],
  unread: [],
  conditionsNotRead: 0,
  conditionsBound: 25,
  requests: 4,
};

/** The command line, after the script's own two words. */
const argv = (...rest: string[]): string[] => [
  'node',
  'sandforge-sync.ts',
  '--source',
  'SRC',
  '--target',
  'TGT',
  '--object',
  'Account',
  ...rest,
];

const ACCOUNTS = Array.from({ length: 150 }, (_, i) => ({
  Id: `001${String(i + 1).padStart(12, '0')}AAA`,
  Name: `Account ${i + 1}`,
}));

const field = (name: string, type: string, over: Record<string, unknown> = {}) => ({
  name,
  type,
  createable: true,
  updateable: true,
  queryable: true,
  nillable: true,
  defaultedOnCreate: false,
  length: 80,
  referenceTo: [],
  picklistValues: [],
  ...over,
});

const DESCRIBED = {
  name: 'Account',
  createable: true,
  updateable: true,
  recordTypeInfos: [],
  fields: [field('Id', 'id', { createable: false, updateable: false }), field('Name', 'string')],
};

/** A lookup of the accounts at a contact the target loses as they are written. */
const KEY_CONTACT = 'Key_Contact__c';

/** What the target is, beside its room to spare. */
interface TargetShape {
  /**
   * The accounts' first write refused whole, every row for its lookup at a
   * contact the target held as the run asked it, and no longer does, as
   * Salesforce refuses one: the run sends them again without it.
   */
  refusesFirst?: boolean;
  /** The accounts the target holds, which a whole read of them takes 1,000 a page, as the org answered. */
  held?: number;
  /**
   * Custom fields of the account beside its name, in both orgs: past some
   * 250, a read names them in column groups, the others by id.
   */
  wide?: number;
  /** A field that holds a person's social security number by its name, unique in both orgs. */
  uniqueNumber?: boolean;
  /** Each account of the source names the one before it as its parent account. */
  parents?: boolean;
  /** Each account names a visit the target holds, in a lookup that may name either of two custom objects. */
  about?: boolean;
  /** Called as the target creates accounts, before it answers. */
  onCreate?: () => void;
  /** Receives the accounts the target is asked to create, as sent. */
  sent?: Array<Record<string, unknown>>;
}

/**
 * A source of 150 accounts and a sandbox target with room to spare, whose
 * every call — a query, a describe, who the session is, a write of up to 200
 * records, its limits — goes through its connection's `request`, looked up
 * at each call as jsforce's methods call the connection's own, and is listed
 * in `targetRequests` as the target took it; each statement it was asked,
 * in `targetStatements`.
 */
function orgs(shape: TargetShape = {}): { targetRequests: string[]; targetStatements: string[] } {
  const targetRequests: string[] = [];
  const targetStatements: string[] = [];
  const page = (records: unknown[]) => ({ records, totalSize: records.length, done: true });
  const described = {
    ...DESCRIBED,
    fields: [
      ...DESCRIBED.fields,
      ...(shape.refusesFirst
        ? [field(KEY_CONTACT, 'reference', { referenceTo: ['Contact'] })]
        : []),
      ...(shape.uniqueNumber ? [field('Customer_SSN__c', 'string', { unique: true })] : []),
      ...(shape.parents ? [field('ParentId', 'reference', { referenceTo: ['Account'] })] : []),
      ...(shape.about
        ? [field('AboutId', 'reference', { referenceTo: ['Lot__c', 'Visit__c'] })]
        : []),
      ...Array.from({ length: shape.wide ?? 0 }, (_, n) =>
        field(`Custom_Field_${String(n).padStart(3, '0')}__c`, 'string'),
      ),
    ],
  };
  const sourceAccounts = ACCOUNTS.map((account, i) => ({
    ...account,
    ...(shape.refusesFirst ? { [KEY_CONTACT]: `003${String(i + 1).padStart(12, '0')}AAA` } : {}),
    ...(shape.parents && i > 0 ? { ParentId: ACCOUNTS[i - 1].Id } : {}),
    ...(shape.about ? { AboutId: `a0V${String(i + 1).padStart(12, '0')}AAA` } : {}),
    ...(shape.uniqueNumber ? { Customer_SSN__c: `123-45-${String(i + 1_000)}` } : {}),
  }));
  const held = Array.from({ length: shape.held ?? 0 }, (_, i) => ({
    Id: `001${String(i + 5_000).padStart(12, '0')}AAA`,
    Name: `Held ${i + 1}`,
  }));
  /** A page of the whole read of the target's accounts, from `from`. */
  const heldPage = (from: number) => ({
    records: held.slice(from, from + 1_000),
    totalSize: held.length,
    done: from + 1_000 >= held.length,
    ...(from + 1_000 < held.length ? { nextRecordsUrl: `/query/next-${from + 1_000}` } : {}),
  });
  let creates = 0;
  /** The accounts the target created, each under an id of its own. */
  let created = 0;
  const conn = (side: 'source' | 'target') => {
    const self: Record<string, unknown> = { version: '66.0' };
    const send = (url: string): Promise<unknown> =>
      (self.request as (request: { method: string; url: string }) => Promise<unknown>)({
        method: 'GET',
        url,
      });
    self.request = async (request: string | { url: string }) => {
      const url = typeof request === 'string' ? request : request.url;
      if (side === 'target') targetRequests.push(url);
      return url === '/limits'
        ? {
            DataStorageMB: { Max: 200, Remaining: 150 },
            DailyApiRequests: { Max: 15_000, Remaining: 14_000 },
            SingleEmail: { Max: 5_000, Remaining: 5_000 },
          }
        : {};
    };
    self.query = async (soql: string) => {
      await send('/query');
      if (side === 'target') targetStatements.push(soql);
      if (soql.includes('FROM Organization')) {
        return page([{ Id: '00D000000000002AAA', IsSandbox: true }]);
      }
      if (/COUNT\(\)/.test(soql)) {
        return {
          records: [],
          totalSize: side === 'source' ? ACCOUNTS.length : held.length,
          done: true,
        };
      }
      if (soql.includes('FROM Account')) {
        if (side === 'source') return page(sourceAccounts);
        // Read whole, page by page; by ids, the accounts of the source the
        // target holds too, when it holds any.
        if (!/ WHERE Id IN /.test(soql)) return heldPage(0);
        return page(shape.held ? ACCOUNTS.filter((account) => soql.includes(account.Id)) : []);
      }
      if (side === 'target' && shape.refusesFirst && soql.includes('FROM Contact WHERE Id IN')) {
        return page([...soql.matchAll(/'(003\w+)'/g)].map(([, Id]) => ({ Id })));
      }
      if (soql.includes('FROM Visit__c WHERE Id IN')) {
        return page([...soql.matchAll(/'(a0V\w+)'/g)].map(([, Id]) => ({ Id })));
      }
      return page([]);
    };
    self.queryMore = async (url: string) => {
      await send('/query/next');
      const from = /next-(\d+)$/.exec(url);
      return from ? heldPage(Number(from[1])) : page([]);
    };
    self.sobject = () => ({
      describe: async () => {
        await send('/sobjects/Account/describe');
        return described;
      },
      create: async (records: unknown[]) => {
        await send('/composite/sobjects');
        shape.onCreate?.();
        shape.sent?.push(...(records as Array<Record<string, unknown>>));
        if (shape.refusesFirst && creates++ === 0) {
          return records.map(() => ({
            success: false,
            errors: [
              {
                statusCode: 'INVALID_CROSS_REFERENCE_KEY',
                message: 'invalid cross reference id',
                fields: [KEY_CONTACT],
              },
            ],
          }));
        }
        return records.map(() => ({
          id: `001${String(900 + created++).padStart(12, '0')}AAA`,
          success: true,
          errors: [],
        }));
      },
      upsert: async (records: unknown[]) => {
        await send('/composite/sobjects/upsert');
        shape.onCreate?.();
        return records.map(() => ({
          id: `001${String(900 + created++).padStart(12, '0')}AAA`,
          success: true,
          created: true,
          errors: [],
        }));
      },
      update: async (records: Array<{ Id: string }>) => {
        await send('/composite/sobjects/update');
        return records.map((record) => ({ id: record.Id, success: true, errors: [] }));
      },
    });
    self.describe = async () => {
      await send('/sobjects/Account/describe');
      return described;
    };
    self.describeGlobal = async () => {
      await send('/sobjects');
      return {
        sobjects: [
          { name: 'Lot__c', keyPrefix: 'a0L' },
          { name: 'Visit__c', keyPrefix: 'a0V' },
        ],
      };
    };
    self.identity = async () => {
      await send('/');
      await send('/id');
      return { user_id: '005000000000007AAA', organization_id: '00D000000000002AAA' };
    };
    self.tooling = {
      query: async (soql: string) => {
        await send('/tooling/query');
        return noFieldClassified(soql);
      },
      queryMore: async () => {
        await send('/tooling/query/next');
        return page([]);
      },
    };
    return self;
  };
  const source = conn('source');
  const target = conn('target');
  vi.mocked(makeConn).mockImplementation(
    (session) => (session.alias === 'SRC' ? source : target) as unknown as Connection,
  );
  return { targetRequests, targetStatements };
}

/**
 * What the target counts of the requests it took: each once, a Tooling
 * request twice, as an org counts it.
 */
function asTheOrgCounts(requests: readonly string[]): number {
  return requests.length + requests.filter((url) => url.startsWith('/tooling/')).length;
}

/** Thrown where the command would exit: a test reads the code. */
class Exited extends Error {
  constructor(readonly code: number | undefined) {
    super(`exit ${code}`);
  }
}

describe('sandforge-sync --json, its API requests', () => {
  let out: string[];

  beforeEach(() => {
    out = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      out.push(String(chunk));
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Exited(code);
    }) as never);
    readAutomation.mockReset();
    readAutomation.mockResolvedValue(QUIET);
  });

  afterEach(() => {
    process.exitCode = undefined;
    vi.restoreAllMocks();
  });

  /** What `main` printed on stdout, read as its summary. */
  const summaryOf = async (line: string[]) => {
    out.length = 0;
    await main(line);
    return JSON.parse(out.join('')) as {
      apiRequests: { estimate?: number; verdict?: string; sent: number };
    };
  };

  it('anonymizes every personal field in the mode everything, and says so on stderr and in --json', async () => {
    const said: string[] = [];
    vi.mocked(process.stderr.write).mockImplementation((chunk) => {
      said.push(String(chunk));
      return true;
    });

    orgs();
    const flagged = (await summaryOf(argv('--dry-run', '--json', '--anonymize-everything'))) as {
      anonymizationMode?: string;
      anonymized?: boolean;
      anonymizedFields?: Record<string, string[]>;
    };
    // An account's name is a customer's: anonymized, as a Forge clone's is.
    expect(flagged).toMatchObject({
      anonymizationMode: 'everything',
      anonymized: true,
      anonymizedFields: { Account: ['Name'] },
    });
    expect(said.join('')).toContain(
      'anonymize: on, the personal fields SandForge recognizes (--anonymize-everything); no salt given',
    );
    expect(said.join('')).not.toContain('Sync copies the personal data as');

    said.length = 0;
    const sent: Array<Record<string, unknown>> = [];
    orgs({ sent });
    const held = process.env.SANDFORGE_ANONYMIZATION;
    const heldSalt = process.env.SANDFORGE_FROZEN_SALT;
    process.env.SANDFORGE_ANONYMIZATION = 'everything';
    process.env.SANDFORGE_FROZEN_SALT = 'a-team-salt-of-sixteen-characters';
    try {
      const ran = (await summaryOf(argv('--json'))) as {
        anonymizationMode?: string;
        anonymized?: boolean;
        result?: { anonymization?: { values?: number; saltSource?: string } };
      };
      expect(ran).toMatchObject({ anonymizationMode: 'everything', anonymized: true });
      expect(ran.result?.anonymization).toMatchObject({ values: 150, saltSource: 'environment' });
      expect(sent).toHaveLength(150);
      expect(sent.some((account) => /^Account \d+$/.test(String(account.Name)))).toBe(false);
      expect(said.join('')).toContain('(SANDFORGE_ANONYMIZATION=everything); pseudonyms keyed');
    } finally {
      if (held === undefined) delete process.env.SANDFORGE_ANONYMIZATION;
      else process.env.SANDFORGE_ANONYMIZATION = held;
      if (heldSalt === undefined) delete process.env.SANDFORGE_FROZEN_SALT;
      else process.env.SANDFORGE_FROZEN_SALT = heldSalt;
    }

    // Standard: the mode said, and no line of it.
    said.length = 0;
    orgs();
    const standard = (await summaryOf(argv('--dry-run', '--json'))) as {
      anonymizationMode?: string;
      anonymized?: boolean;
    };
    expect(standard).toMatchObject({ anonymizationMode: 'standard', anonymized: false });
    expect(said.join('')).not.toContain('anonymize:');
  });

  it('names, before it writes, the fields the target holds unique that it writes as read, once on stderr with --json', async () => {
    const lines: string[] = [];
    /** What had been said when the target was first asked to create an account. */
    let before: string | undefined;
    for (const stream of [process.stdout, process.stderr]) {
      vi.mocked(stream.write).mockImplementation((chunk) => {
        lines.push(String(chunk));
        return true;
      });
    }
    const line =
      'Account.Customer_SSN__c: personal, written as read: the target holds it unique, a key a ' +
      'write may match on\n';
    const said = async (...flags: string[]): Promise<{ before: number; all: number }> => {
      lines.length = 0;
      before = undefined;
      const onCreate = (): void => {
        before ??= lines.join('');
      };
      orgs({ uniqueNumber: true, onCreate });
      await main(argv('--anonymize-everything', ...flags));
      const times = (text = ''): number => text.split(line).length - 1;
      return { before: times(before), all: times(lines.join('')) };
    };

    // Said after it too without --json, with the rest of what it anonymized.
    expect(await said()).toEqual({ before: 1, all: 2 });
    expect(await said('--json')).toEqual({ before: 1, all: 1 });
    // A dry run says it once, among what a run would anonymize.
    expect(await said('--dry-run')).toEqual({ before: 0, all: 1 });
    expect(await said('--dry-run', '--json')).toEqual({ before: 0, all: 1 });
  });

  it('names the personal fields a run that does not anonymize copies, a dry run and a run alike', async () => {
    const said: string[] = [];
    vi.mocked(process.stderr.write).mockImplementation((chunk) => {
      said.push(String(chunk));
      return true;
    });
    const line =
      'copies as SRC holds them 1 field(s) of 1 object(s) it recognizes as personal: Account 1 ' +
      '(--json names each); --anonymize-everything replaces them';

    for (const flags of [['--dry-run', '--json'], ['--json']]) {
      said.length = 0;
      orgs();
      const summary = (await summaryOf(argv(...flags))) as { personalFieldsCopied?: unknown };
      expect(summary.personalFieldsCopied).toEqual({ Account: ['Name'] });
      expect(said.join('')).toContain(line);
    }

    // A run that anonymizes copies none of them as held.
    said.length = 0;
    orgs();
    const anonymized = await summaryOf(argv('--dry-run', '--json', '--anonymize-everything'));
    expect(anonymized).not.toHaveProperty('personalFieldsCopied');
    expect(said.join('')).not.toContain('it recognizes as personal');
  });

  it('names the short texts it reads in the head of --json beside the fields it anonymizes, a dry run and a run alike, and says their line without --json', async () => {
    const said: string[] = [];
    vi.mocked(process.stderr.write).mockImplementation((chunk) => {
      said.push(String(chunk));
      return true;
    });
    const held = process.env.SANDFORGE_FROZEN_SALT;
    process.env.SANDFORGE_FROZEN_SALT = 'a-team-salt-of-sixteen-characters';
    try {
      // A text field no rule names: read for the personal data it holds.
      orgs({ wide: 1 });
      const dry = (await summaryOf(argv('--dry-run', '--json', '--anonymize-everything'))) as {
        anonymizedFields?: Record<string, string[]>;
        shortTexts?: Record<string, string[]>;
        namesInTexts?: unknown;
      };
      expect(dry.anonymizedFields).toEqual({ Account: ['Name'] });
      expect(dry.shortTexts).toEqual({ Account: ['Custom_Field_000__c'] });

      orgs({ wide: 1 });
      const ran = (await summaryOf(argv('--json', '--anonymize-everything'))) as {
        anonymizedFields?: Record<string, string[]>;
        shortTexts?: Record<string, string[]>;
        namesInTexts?: unknown;
        result?: { anonymization?: { shortTexts?: Record<string, string[]> } };
      };
      expect(ran.shortTexts).toEqual({ Account: ['Custom_Field_000__c'] });
      expect(ran.shortTexts).toEqual(ran.result?.anonymization?.shortTexts);
      // The accounts' names, read ahead of the write: a describe and a page,
      // and the describe of the contacts an account's texts are read for.
      const names = { people: 0, companies: 150, wholeTables: true, requests: 3 };
      expect([dry.namesInTexts, ran.namesInTexts]).toEqual([names, names]);

      // Without --json, the run says the line of its short texts.
      said.length = 0;
      out.length = 0;
      orgs({ wide: 1 });
      await main(argv('--anonymize-everything'));
      expect(out.join('')).toContain('  1 short text(s) of 1 object(s) no rule names');
    } finally {
      if (held === undefined) delete process.env.SANDFORGE_FROZEN_SALT;
      else process.env.SANDFORGE_FROZEN_SALT = held;
    }
  });

  it('says before its first write the field it matches on and leaves as read, and names it at the end and in the head of --json', async () => {
    const line = [...argv().slice(0, -1), 'Account:Name', '--anonymize-everything'];
    let before = '';
    orgs({ onCreate: () => (before ||= out.join('')) });
    await main(line);
    expect(before).toContain(
      'anonymize: written as read, whatever it holds of a person: Account.Name: the write finds ' +
        "the target's records by it",
    );
    const after = out.join('').slice(before.length);
    expect(after).toContain(
      "  Account.Name: personal, written as read: the write matches the target's records on it",
    );

    orgs();
    expect(await summaryOf([...line, '--json'])).toMatchObject({
      anonymizedFields: {},
      keysAsRead: { Account: ['Name'] },
    });
  });

  it('refuses a salt file it cannot read before any org is reached', async () => {
    const said: string[] = [];
    vi.mocked(process.stderr.write).mockImplementation((chunk) => {
      said.push(String(chunk));
      return true;
    });
    const requests = orgs();

    await expect(
      main(argv('--anonymize-everything', '--salt-file', '/nowhere/team.salt')),
    ).rejects.toThrow(new Exited(2));
    expect(said.join('')).toContain('--salt-file /nowhere/team.salt: the salt could not be read');
    expect(requests.targetRequests).toEqual([]);
  });

  it('says every request it sent the target beside what its gate priced, a dry run and a run alike', async () => {
    const dry = orgs();
    const planned = await summaryOf(argv('--dry-run', '--json'));
    // Every request the target took, as it counts them: the source's are its own.
    expect(planned.apiRequests.sent).toBe(asTheOrgCounts(dry.targetRequests));
    expect(planned.apiRequests.verdict).toBe('fits');

    const real = orgs();
    const ran = await summaryOf(argv('--json'));
    expect(ran.apiRequests.sent).toBe(asTheOrgCounts(real.targetRequests));
    // Its write: 150 accounts in one call.
    expect(real.targetRequests.filter((url) => url === '/composite/sobjects')).toHaveLength(1);
    // Who the run writes as, read once, its two requests among those sent.
    expect(real.targetRequests.filter((url) => url === '/' || url === '/id')).toHaveLength(2);
    // Priced with what it sent before its gate, as sent: never fewer than
    // it then sent, and the dry run says what the run would.
    expect(ran.apiRequests.estimate).toBeGreaterThanOrEqual(ran.apiRequests.sent);
    expect(planned.apiRequests.estimate).toBeGreaterThanOrEqual(ran.apiRequests.sent);
  });

  it('keeps the dates it moves on the records of the other runs of its target, and prices the reads that takes', async () => {
    const around = vi.spyOn(MovedDates.prototype, 'around');
    const priced = async (...flags: string[]): Promise<number | undefined> => {
      orgs();
      return (await summaryOf(argv(...flags, '--json'))).apiRequests.estimate;
    };
    const alone = await priced('--dry-run');
    noteStorageWritten('00D000000000002AAA', { Account: 1 }, { over: [] });

    // A describe, what one call of 150 accounts goes under, before and after it, three levels up,
    // and when they were saved.
    expect(await priced('--dry-run')).toBe((alone ?? 0) + 1 + 7);
    expect(around).not.toHaveBeenCalled();
    await priced();
    expect(around.mock.calls.map(([, { objectApiName, does }]) => [objectApiName, does])).toEqual([
      ['Account', 'write'],
    ]);
  });

  it('prices an update with the reads of what it writes over, sent past its gate: never fewer than it sends', async () => {
    const real = orgs();
    const ran = await summaryOf(argv('--operation', 'update', '--json'));

    // Its write, and before it the read of what it writes over.
    expect(real.targetRequests.filter((url) => url === '/composite/sobjects/update')).toHaveLength(
      1,
    );
    expect(ran.apiRequests.sent).toBe(asTheOrgCounts(real.targetRequests));
    expect(ran.apiRequests.estimate).toBeGreaterThanOrEqual(ran.apiRequests.sent);
  });

  it('prices the rows the target refused sent again, a call a pass: never fewer than it sends', async () => {
    const real = orgs({ refusesFirst: true });
    const ran = await summaryOf(argv('--json'));

    // Its write, refused whole, then sent again without the lookup.
    expect(real.targetRequests.filter((url) => url === '/composite/sobjects')).toHaveLength(2);
    expect(ran.apiRequests.sent).toBe(asTheOrgCounts(real.targetRequests));
    expect(ran.apiRequests.estimate).toBeGreaterThanOrEqual(ran.apiRequests.sent);
  });

  it('asks a lookup that may name two custom objects of the one its ids are of, the list of them read once and priced', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const real = orgs({ about: true, sent });
    const ran = await summaryOf(argv('--json'));

    expect(real.targetStatements.filter((soql) => /FROM (Lot|Visit)__c /.test(soql))).toEqual([
      expect.stringContaining('FROM Visit__c '),
    ]);
    expect(real.targetRequests.filter((url) => url === '/sobjects')).toHaveLength(1);
    expect(sent.filter(({ AboutId }) => AboutId !== undefined)).toHaveLength(150);
    expect(ran.apiRequests.sent).toBe(asTheOrgCounts(real.targetRequests));
    expect(ran.apiRequests.estimate).toBeGreaterThanOrEqual(ran.apiRequests.sent);
  });

  describe('of a configuration that runs both ways', () => {
    let dir: string;
    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), 'sandforge-sync-both-ways-'));
    });
    afterEach(() => {
      rmSync(dir, { recursive: true, force: true });
    });

    /** A saved configuration updating the accounts under a filter, both ways. */
    const bothWays = (): string[] => {
      const file = join(dir, 'config.json');
      writeFileSync(
        file,
        JSON.stringify({
          id: 'cfg-both-ways',
          name: 'Accounts both ways',
          description: '',
          sourceOrgId: '00D000000000001AAA',
          targetOrgId: '00D000000000002AAA',
          direction: 'bidirectional',
          mode: 'full',
          objects: [
            {
              objectApiName: 'Account',
              operation: 'update',
              where: "Name LIKE 'Account%'",
              fieldMappings: [],
              transformRules: [],
              excludedFields: [],
              addOnFields: [],
              insertOrder: 0,
            },
          ],
          conflictStrategy: 'source_wins',
          enableRollback: false,
        }),
      );
      return [
        'node',
        'sandforge-sync.ts',
        '--config-file',
        file,
        '--store',
        join(dir, 'store'),
        '--source',
        'SRC',
        '--target',
        'TGT',
      ];
    };

    it('reads the target’s records its rows find by their ids, not under the filter, and prices that read: never fewer than it sends', async () => {
      const real = orgs({ held: 12_000 });
      out.length = 0;
      await main([...bothWays(), '--json']);
      const ran = JSON.parse(out.join('')) as {
        apiRequests: { estimate?: number; sent: number };
      };

      // The 150 accounts it writes, in one statement: a target of 12,000 was
      // counted and read whole, a request a page.
      const compared = real.targetStatements.filter(
        (soql) => / FROM Account\b/.test(soql) && !/LastModifiedById/.test(soql),
      );
      expect(compared).toEqual([expect.stringMatching(/ WHERE Id IN \('[^)]+'\)$/)]);
      expect(real.targetRequests.filter((url) => url === '/query/next')).toEqual([]);
      expect(ran.apiRequests.sent).toBe(asTheOrgCounts(real.targetRequests));
      expect(ran.apiRequests.estimate).toBeGreaterThanOrEqual(ran.apiRequests.sent);
    });

    it('prices that read of an object too wide for one statement in its column groups: never fewer than it sends', async () => {
      const real = orgs({ held: 5_000, wide: 600 });
      out.length = 0;
      await main([...bothWays(), '--json']);
      const ran = JSON.parse(out.join('')) as {
        apiRequests: { estimate?: number; sent: number };
      };

      const compared = real.targetStatements.filter(
        (soql) => / FROM Account WHERE Id IN \(/.test(soql) && /Custom_Field_/.test(soql),
      );
      expect(compared.length).toBeGreaterThanOrEqual(3);
      expect(ran.apiRequests.sent).toBe(asTheOrgCounts(real.targetRequests));
      expect(ran.apiRequests.estimate).toBeGreaterThanOrEqual(ran.apiRequests.sent);
    });
  });

  it('prices the updates that give each account its parent once both are in: never fewer than it sends', async () => {
    const real = orgs({ parents: true });
    const ran = await summaryOf(argv('--batch-size', '10', '--json'));

    // Fifteen calls of ten accounts, without their parent, then fifteen
    // updates that give 149 of them the copy of theirs, priced nowhere.
    expect(real.targetRequests.filter((url) => url === '/composite/sobjects')).toHaveLength(15);
    expect(real.targetRequests.filter((url) => url === '/composite/sobjects/update')).toHaveLength(
      15,
    );
    expect(ran.apiRequests.sent).toBe(asTheOrgCounts(real.targetRequests));
    expect(ran.apiRequests.estimate).toBeGreaterThanOrEqual(ran.apiRequests.sent);
  });

  it('says what it sent when its gate never priced the run', () => {
    expect(syncApiRequestsJson(undefined, 12)).toEqual({ sent: 12 });
    expect(
      syncApiRequestsJson({ verdict: 'fits', estimate: 20, remaining: 900, max: 1_000 }, 12),
    ).toEqual({ verdict: 'fits', estimate: 20, remaining: 900, max: 1_000, sent: 12 });
  });
});

describe('sandforge-sync, a run whose read of the source the bound cut short', () => {
  let out: string[];

  beforeEach(() => {
    out = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      out.push(String(chunk));
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Exited(code);
    }) as never);
    readAutomation.mockReset();
    readAutomation.mockResolvedValue(QUIET);
  });

  afterEach(() => {
    process.exitCode = undefined;
    vi.restoreAllMocks();
  });

  /** The source's 150 accounts read up to 100 of them. */
  const CUT = [{ objectApiName: 'Account', read: 100, bound: 100 }];

  it('says partial under result.status and at the end of its file, as its exit 3 says it', async () => {
    // It exited 3 under --fail-on-partial and printed "status": "success",
    // its file ending on success too: a pipeline reading the summary saw a
    // whole copy of an object it copied in part.
    orgs();
    await main(argv('--max-records-per-object', '100', '--json', '--fail-on-partial'));
    const ran = JSON.parse(out.join('')) as {
      result: { status: string };
      readCut?: unknown;
      created: { runFile?: string };
    };

    expect(process.exitCode).toBe(3);
    expect(ran.readCut).toEqual(CUT);
    expect(ran.result.status).toBe('partial');
    expect(readRunFile(readFileSync(ran.created.runFile ?? '', 'utf8'))?.end?.status).toBe(
      'partial',
    );
  });

  it('says partial without --fail-on-partial too, and exits 0', async () => {
    orgs();
    await main(argv('--max-records-per-object', '100', '--json'));
    const ran = JSON.parse(out.join('')) as { result: { status: string } };

    expect(ran.result.status).toBe('partial');
    expect(process.exitCode).toBeUndefined();
  });

  it('exits 3 on a dry run under --fail-on-partial whose read the bound cut, as the run would, and 0 without it', async () => {
    // A dry run reads the source as the run does, to the same bound: it said
    // the cut under readCut and exited 0, and a pipeline gating its run on
    // the dry run went on to copy part of the object.
    orgs();
    await main(argv('--dry-run', '--max-records-per-object', '100', '--json', '--fail-on-partial'));
    expect((JSON.parse(out.join('')) as { readCut?: unknown }).readCut).toEqual(CUT);
    expect(process.exitCode).toBe(3);

    process.exitCode = undefined;
    out.length = 0;
    orgs();
    await main(argv('--dry-run', '--max-records-per-object', '100', '--fail-on-partial'));
    expect(process.exitCode).toBe(3);

    process.exitCode = undefined;
    out.length = 0;
    orgs();
    await main(argv('--dry-run', '--max-records-per-object', '100', '--json'));
    expect(process.exitCode).toBeUndefined();
  });

  it('exits 0 on a dry run under --fail-on-partial that read every record', async () => {
    orgs();
    await main(argv('--dry-run', '--json', '--fail-on-partial'));

    expect((JSON.parse(out.join('')) as { readCut?: unknown }).readCut).toBeUndefined();
    expect(process.exitCode).toBeUndefined();
  });
});

describe('sandforge-sync, what it writes, for the storage gates of its target', () => {
  /** The target's own id, as its Organization record gives it. */
  const ORG_ID = '00D000000000002AAA';
  /** 2 KB an account, as a gate that knows nothing of the run sizes it. */
  const bytesOf = (_object: string, rows: number): number => rows * 2 * 1024;
  /**
   * The 150 accounts the run copies, in MB, as its gate weighed them: the
   * fake source answers every count with its 150 accounts, those it counts
   * as person accounts too, which the gate weighs at 4 KB each.
   */
  const RUN_MB = (150 * 4) / 1024;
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
      throw new Exited(code);
    }) as never);
    readAutomation.mockReset();
    readAutomation.mockResolvedValue(QUIET);
  });

  afterEach(() => {
    process.exitCode = undefined;
    vi.restoreAllMocks();
  });

  it("adds its entry to this machine's audit trail, which Reports lists, with what it did per object", async () => {
    // A sync from a terminal left no entry anywhere: Reports and Home said
    // nothing of what it wrote.
    orgs();
    const trail = () => diskAuditTrail(auditTrailFolderOf(), () => undefined).read();
    const before = trail().length;

    await main(argv('--json'));

    const added = trail().slice(before);
    expect(added.map((e) => [e.action, e.module, e.outcome, e.surface, e.orgId])).toEqual([
      ['sync_execute', 'sync', 'success', 'cli', ORG_ID],
    ]);
    expect(added[0]?.objects).toEqual([
      { objectApiName: 'Account', created: 150, updated: 0, deleted: 0, failed: 0 },
    ]);
    expect(added[0]?.orgAlias).toBe('TGT');
  });

  it('notes before its first write what its gate let it through to write, and its end closes it', async () => {
    // A sync noted nothing, not even at its end: a seed or a clone started
    // while it wrote, or minutes after, read room it had taken.
    let whileWriting: ReturnType<typeof uncountedWritesOf>;
    orgs({
      onCreate: () => {
        whileWriting ??= uncountedWritesOf(ORG_ID, 150, bytesOf);
      },
    });

    await main(argv('--json'));

    expect(whileWriting).toMatchObject({ runs: 1, writing: 1 });
    expect(whileWriting?.mb).toBeCloseTo(RUN_MB, 6);
    // Ended: what it created, no longer as still writing, weighed as its gate
    // weighed it. Weighed as any account, a run of person accounts was taken
    // off for less than it took once it ended.
    expect(uncountedWritesOf(ORG_ID, 150, bytesOf)).toEqual({ mb: RUN_MB, runs: 1, minutes: 1 });
  });

  it('takes off, at its gate, what a run from this machine is still writing to the same target, and says it', async () => {
    orgs();
    noteStorageSaid(ORG_ID, 150);
    noteStorageBegun(ORG_ID, 'a-seed-still-writing', 3);

    await main(argv('--dry-run'));

    expect(out.join('')).toContain(
      'data storage of TGT: 150 MB left of 200 MB (about 3 MB of it taken by what a run from ' +
        'this machine is still writing to TGT, begun 1 minute(s) ago, which Salesforce has not ' +
        'counted yet)',
    );
  });

  it('notes what a run that stopped on an error created', async () => {
    orgs();
    const execute = SyncOrchestrator.prototype.execute;
    vi.spyOn(SyncOrchestrator.prototype, 'execute').mockImplementation(async function (
      this: SyncOrchestrator,
      ...args: Parameters<SyncOrchestrator['execute']>
    ) {
      await execute.apply(this, args);
      throw new Error('ECONNRESET: socket hang up');
    });

    await expect(main(argv('--json'))).rejects.toThrow('ECONNRESET');

    expect(err.join('')).toContain('the run stopped on an error');
    expect(uncountedWritesOf(ORG_ID, 150, bytesOf)).toEqual({ mb: RUN_MB, runs: 1, minutes: 1 });
  });

  it('notes nothing of a dry run', async () => {
    orgs();

    await main(argv('--dry-run', '--json'));

    expect(uncountedWritesOf(ORG_ID, 150, bytesOf)).toBeUndefined();
  });
});

describe('what a Sync’s dry run ends on', () => {
  let out: string[];

  beforeEach(() => {
    out = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      out.push(String(chunk));
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    readAutomation.mockReset();
    readAutomation.mockResolvedValue(QUIET);
  });

  afterEach(() => {
    process.exitCode = undefined;
    vi.restoreAllMocks();
  });

  it('says nothing was written, what a real run would write, and the line that runs it', async () => {
    orgs();

    await main(argv('--dry-run'));

    const lines = out.join('').trimEnd().split('\n');
    expect(lines.slice(-4)).toEqual([
      'Dry run: nothing was written to TGT.',
      'Would write 150 records in 1 object (Account 150).',
      'A real run would go. To run it:',
      `  ${commandOf('sync')} --source SRC --target TGT --object Account`,
    ]);
    // The line reads as the dry run's, but for the dry run itself.
    const words = (lines.at(-1) ?? '').slice(commandOf('sync').length + 3).split(' ');
    expect(parseArgs(['node', 'sandforge-sync.ts', ...words])).toEqual({
      ...parseArgs(argv('--dry-run')),
      dryRun: false,
    });
  });
});

describe('the verdict of a Sync’s dry run', () => {
  const simulated = (over: Record<string, unknown>) => ({
    objectApiName: 'Account',
    insert: 0,
    update: 0,
    delete: 0,
    refused: 0,
    ...over,
  });

  it('counts what a real run would create, update and delete, and what the target would refuse', () => {
    const verdict = syncDryRunVerdict(
      argv('--dry-run'),
      'TGT',
      {
        objects: [
          simulated({ insert: 2, update: 3, delete: 1, refused: 4 }),
          simulated({ objectApiName: 'Contact' }),
        ] as never,
      },
      [],
    );

    expect(verdict.writes).toEqual({
      verb: 'write',
      objects: [
        { objectApiName: 'Account', count: 5 },
        { objectApiName: 'Contact', count: 0 },
      ],
      deletes: [
        { objectApiName: 'Account', count: 1 },
        { objectApiName: 'Contact', count: 0 },
      ],
      failed: 4,
    });
    // The one count that destroys is said on its own, not among the writes.
    expect(wouldWriteLine(verdict.writes ?? { verb: 'write', objects: [] })).toBe(
      'Would write 5 records in 1 object (Account 5), and delete 1 record in 1 object ' +
        '(Account 1). 4 records would fail, as said above.',
    );
    expect(verdict.unfinished).toBeUndefined();
  });

  it('stops short of a line to run on a read that failed with no code, which a real run meets too', () => {
    const verdict = syncDryRunVerdict(
      argv('--dry-run'),
      'TGT',
      { objects: [], error: 'Contact could not be read: INVALID_TYPE' },
      [],
    );

    expect(verdict.unfinished).toBe('Contact could not be read: INVALID_TYPE');
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Connection } from 'jsforce';

vi.mock('../src/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('./sfSession.js', () => ({
  loadOrg: vi.fn(async (alias: string) => ({ alias })),
  makeConn: vi.fn(),
}));
vi.mock('./sandforge-clone.js', async (original) => ({
  ...(await original<typeof import('./sandforge-clone.js')>()),
  targetAutomationReader: vi.fn(() => ({
    read: async () => ({ objectsRead: [], objects: [], unread: [] }),
  })),
}));

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeConn } from './sfSession.js';
import { main } from './sandforge-seed.js';
import { addressFields, addressRefusal } from '../src/modules/seed/addressPicklists.fixtures.js';

/*
 * The command line hands Seed the address picklists of the describe it reads
 * (`describeAddressPicklists`): without it, a French seed into a Developer
 * Edition with state and country picklists sent "France" with a region the
 * org does not list, and every account was refused.
 */

/** Account, as an org with state and country picklists describes it. */
const ACCOUNT = {
  name: 'Account',
  createable: true,
  recordTypeInfos: [],
  fields: [
    { name: 'Id', type: 'id', createable: false, nillable: false, length: 18 },
    { name: 'Name', type: 'string', createable: true, nillable: false, length: 255 },
    { name: 'BillingCity', type: 'string', createable: true, nillable: true, length: 40 },
    ...addressFields('Billing').map((field) => ({ nillable: true, ...field })),
  ].map((f) => ({ referenceTo: [], defaultedOnCreate: false, picklistValues: [], ...f })),
};

/** Accounts with an address the faker draws, as the built-in templates write them. */
const TEMPLATE = {
  name: 'addresses',
  strategy: 'faker',
  objects: [
    {
      objectApiName: 'Account',
      recordCount: 5,
      insertOrder: 0,
      excludedFields: [],
      fieldRules: [
        { fieldApiName: 'Name', ruleType: 'faker', config: { fakerMethod: 'company' } },
        { fieldApiName: 'BillingCity', ruleType: 'faker', config: { fakerMethod: 'city' } },
        { fieldApiName: 'BillingState', ruleType: 'faker', config: { fakerMethod: 'state' } },
        { fieldApiName: 'BillingCountry', ruleType: 'faker', config: { fakerMethod: 'country' } },
      ],
    },
  ],
};

/**
 * A sandbox that describes Account with state and country picklists, and
 * refuses an account whose address they do not take, as such an org does.
 * Every record it is sent is kept.
 */
function fakeOrg() {
  const sent: Array<Record<string, unknown>> = [];
  let made = 0;
  const page = (records: unknown[]) => ({ totalSize: records.length, done: true, records });
  const conn = {
    sobject: () => ({
      describe: async () => ACCOUNT,
      create: async (records: Array<Record<string, unknown>>) => {
        sent.push(...records);
        return records.map((record) => {
          const refusal = addressRefusal(record, 'Billing');
          return refusal
            ? { success: false, errors: refusal.errorDetails }
            : { success: true, id: `001${String(made++).padStart(12, '0')}AAA` };
        });
      },
    }),
    describe: async () => ACCOUNT,
    describeGlobal: async () => ({ sobjects: [{ name: 'Account', createable: true }] }),
    query: async (soql: string) =>
      soql.includes('FROM Organization')
        ? page([{ Id: '00D000000000002AAA', IsSandbox: true }])
        : page([]),
    tooling: { query: async () => page([]) },
    request: async () => ({}),
  };
  vi.mocked(makeConn).mockReturnValue(conn as unknown as Connection);
  return { sent };
}

describe('a seed from the command line into an org with state and country picklists', () => {
  let dir: string;
  let stdout: string;
  let file: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sandforge-seed-addresses-'));
    file = join(dir, 'addresses.sandforge-seed.json');
    writeFileSync(file, JSON.stringify(TEMPLATE));
    stdout = '';
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      stdout += String(chunk);
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  });

  afterEach(() => {
    process.exitCode = undefined;
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  /** A seed of the template into TGT in French, with `extra` flags. */
  const argv = (...extra: string[]): string[] => [
    'node',
    'sandforge-seed.ts',
    '--target',
    'TGT',
    '--template-file',
    file,
    '--locale',
    'fr_FR',
    '--seed',
    '7',
    ...extra,
  ];

  it('writes every account by the codes the org lists, a French region left out', async () => {
    const org = fakeOrg();

    await main(argv('--json'));

    expect(org.sent).toHaveLength(5);
    for (const account of org.sent) {
      expect(account.BillingCountryCode).toBe('FR');
      expect(account).not.toHaveProperty('BillingCountry');
      expect(account).not.toHaveProperty('BillingState');
      expect(account).not.toHaveProperty('BillingStateCode');
    }
    const summary = JSON.parse(stdout) as {
      result: { objectResults: Array<{ recordsCreated: number; recordsFailed: number }> };
    };
    expect(summary.result.objectResults[0]).toMatchObject({ recordsCreated: 5, recordsFailed: 0 });
  });

  it('says on its dry run how many accounts it draws without their region, and why', async () => {
    const org = fakeOrg();

    await main(argv('--dry-run'));

    expect(org.sent).toEqual([]);
    expect(stdout).toContain(
      '\n      Drawn without BillingState on 5 records: this org takes a state only from its ' +
        'picklist (BillingStateCode), which lists no state for France (5).',
    );
  });
});

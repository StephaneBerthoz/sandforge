import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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

import { FollowingPricesTarget } from '../src/test/followingPrices.js';
import { makeConn } from './sfSession.js';
import { main } from './sandforge-seed.js';

/*
 * A template with a price that uses the standard price (`UseStandardPrice`),
 * run through the command line against a sandbox that holds that one at 77: it
 * refuses the price at the amount of the template, as a real org did.
 */

const TARGET_ORG = '00D000000000002AAA';

const field = (name: string, type: string, extra: Record<string, unknown> = {}) => ({
  name,
  type,
  createable: name !== 'Id',
  updateable: name !== 'Id',
  nillable: true,
  length: 80,
  referenceTo: [],
  defaultedOnCreate: false,
  picklistValues: [],
  ...extra,
});

const PRICE_FIELDS = [
  field('Id', 'id'),
  field('Pricebook2Id', 'reference', { referenceTo: ['Pricebook2'] }),
  field('Product2Id', 'reference', { referenceTo: ['Product2'] }),
  field('UnitPrice', 'currency', { precision: 18, scale: 2 }),
  field('UseStandardPrice', 'boolean', { nillable: false, defaultedOnCreate: true }),
  field('IsActive', 'boolean', { nillable: false, defaultedOnCreate: true }),
];

/** A sandbox that holds a product at 77 in its standard price book, and a price book with none of it. */
function sandbox() {
  const org = new FollowingPricesTarget();
  const book = org.create('Pricebook2', { Name: 'Partners' });
  const sent: Array<Record<string, unknown>> = [];
  const page = (records: unknown[]) => ({ totalSize: records.length, done: true, records });
  const describe = async (name: string) => ({
    name,
    createable: true,
    recordTypeInfos: [],
    fields: PRICE_FIELDS,
  });
  const conn = {
    sobject: (name: string) => ({
      describe: () => describe(name),
      create: async (records: Array<Record<string, unknown>>) =>
        records.map((record) => {
          sent.push(record);
          const answer = org.create(name, record);
          return 'id' in answer
            ? { success: true, id: answer.id, errors: [] }
            : { success: false, errors: [{ message: answer.refused }] };
        }),
    }),
    describe,
    describeGlobal: async () => ({ sobjects: [{ name: 'PricebookEntry', createable: true }] }),
    identity: async () => ({ user_id: '005000000000001AAA' }),
    query: async (soql: string) =>
      page(
        soql.includes('FROM Organization')
          ? [{ Id: TARGET_ORG, IsSandbox: true }]
          : org.query(soql),
      ),
    tooling: { query: async () => page([]) },
    request: async () => ({}),
  };
  vi.mocked(makeConn).mockReturnValue(conn as unknown as Connection);
  const held = org.held.Product2.find(({ Name }) => Name === 'HELD');
  const values = {
    Pricebook2Id: 'id' in book ? book.id : '',
    Product2Id: String(held?.Id),
    UnitPrice: 10,
    UseStandardPrice: true,
  };
  return { org, sent, values };
}

const AT_THE_STANDARD =
  '1 price(s) that use the standard price (UseStandardPrice) go in at the amount the target org ' +
  'holds it at, not the one read, as Salesforce requires.';

describe('sandforge seed and a price of the template that uses the standard price', () => {
  const journalBefore = process.env['SANDFORGE_JOURNAL_DIR'];
  let dir: string;
  let stdout: string;
  let stderr: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sandforge-seed-prices-'));
    process.env['SANDFORGE_JOURNAL_DIR'] = join(dir, 'journal');
    stdout = '';
    stderr = '';
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      stdout += String(chunk);
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
      stderr += String(chunk);
      return true;
    });
  });

  afterEach(() => {
    if (journalBefore === undefined) delete process.env['SANDFORGE_JOURNAL_DIR'];
    else process.env['SANDFORGE_JOURNAL_DIR'] = journalBefore;
    rmSync(dir, { recursive: true, force: true });
    process.exitCode = undefined;
    vi.restoreAllMocks();
  });

  /** The command line of a template of one price holding `values`. */
  function line(values: Record<string, unknown>, ...extra: string[]): string[] {
    const file = join(dir, 'prices.json');
    const template = {
      name: 'Prices',
      description: '',
      strategy: 'faker',
      objects: [
        {
          objectApiName: 'PricebookEntry',
          recordCount: 1,
          fieldRules: Object.entries(values).map(([fieldApiName, staticValue]) => ({
            fieldApiName,
            ruleType: 'static',
            config: { staticValue },
          })),
          excludedFields: [],
          insertOrder: 0,
        },
      ],
      relations: [],
      tags: [],
    };
    writeFileSync(file, JSON.stringify(template));
    return ['node', 'sandforge-seed.ts', '--target', 'TGT', '--template-file', file, ...extra];
  }

  it('writes it at the amount the org holds that one at, and says so', async () => {
    const { org, sent, values } = sandbox();

    await main(line(values, '--seed', '7'));

    expect(sent).toMatchObject([{ UnitPrice: 77, UseStandardPrice: true }]);
    expect(org.followed()).toEqual({ HELD: 77 });
    expect(stdout, stderr).toContain('status:  success');
    expect(stdout).toContain(AT_THE_STANDARD);
    expect(process.exitCode ?? 0).toBe(0);
  });

  it('says it of a dry run too, which writes nothing', async () => {
    const { sent, values } = sandbox();

    await main(line(values, '--seed', '7', '--dry-run'));

    expect(sent).toEqual([]);
    expect(stdout, stderr).toContain('PricebookEntry: 1 would be created');
    expect(stdout).toContain(AT_THE_STANDARD);
    expect(process.exitCode ?? 0).toBe(0);
  });
});

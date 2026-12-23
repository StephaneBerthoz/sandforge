import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Connection, DescribeSObjectResult } from 'jsforce';
import type { EnvRunResult, ForgeFieldNotWritten } from '@sandforge/shared';

vi.mock('../src/core/connection/sfRun.js', () => ({ askSf: vi.fn() }));
vi.mock('./sfSession.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./sfSession.js')>();
  return { ...actual, loadOrg: vi.fn(), makeConn: vi.fn() };
});

import { loadOrg, makeConn } from './sfSession.js';
import { selectRows, type FakeRow } from '../src/test/fakeSoql.js';
import { jsonResult, main, summaryLines } from './sandforge-clone';
import { runResultLines } from './env/envApply.js';
import {
  forgeDryRunCount,
  forgeRunCount,
  readForgeDryRun,
  readForgeRun,
  type ForgeRunAnswer,
} from './env/kinds/forge.js';
import type { ExecutionSummary } from '../src/modules/forge/ForgeExecutor.js';

/*
 * A field the source lets the clone write and the target does not was left
 * out of every row without a word: the clone said success, and the field was
 * empty in every record it created. The command says which, and why.
 */

/** Thrown in place of `process.exit` so a test can read the code it was given. */
class ExitCalled extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${String(code)})`);
  }
}

const ACCOUNT = '001000000000001AAA';

const summary = (overrides: Partial<ExecutionSummary>): ExecutionSummary => ({
  successCount: 1,
  updatedCount: 0,
  linkedCount: 0,
  wouldInsertCount: 0,
  failedCount: 0,
  skippedCount: 0,
  remapCount: 1,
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

const NOT_WRITTEN: ForgeFieldNotWritten[] = [
  { objectApiName: 'Account', field: 'Legacy__c', reason: 'absent', rows: 1 },
  { objectApiName: 'Account', field: 'Region__c', reason: 'hidden', rows: 12 },
  { objectApiName: 'Contact', field: 'Score__c', reason: 'not-creatable', rows: 3 },
  {
    objectApiName: 'Contact',
    field: 'Tier__c',
    reason: 'unclassified',
    rows: 2,
    unclassifiedBecause: 'INSUFFICIENT_ACCESS: FieldDefinition',
  },
  { objectApiName: 'Case', field: 'Kind__c', reason: 'unclassified', rows: 1 },
  { objectApiName: 'Case', field: 'CurrencyIsoCode', reason: 'absent', rows: 4 },
];

describe('sandforge-clone: the fields the target takes no value of, in the summary', () => {
  it('names each field under its object, with the rows sent that carried a value and why the target took none', () => {
    const lines = summaryLines(summary({ fieldsNotWritten: NOT_WRITTEN }));

    const at = lines.indexOf(
      'fields left out of the records sent, the target taking none of their values (3 object(s)):',
    );
    expect(at).toBeGreaterThan(0);
    expect(lines.slice(at + 1, at + 7)).toEqual([
      '  Account  Legacy__c on 1 row sent: not in the target; deploy it there to copy its values',
      '  Account  Region__c on 12 rows sent: hidden from the user the run writes as by field-level security; give that user Edit on it',
      '  Contact  Score__c on 3 rows sent: read only for the user the run writes as',
      '  Contact  Tier__c on 2 rows sent: left out of what the target shows the user the run writes as; hidden there or missing, its FieldDefinition could not tell (INSUFFICIENT_ACCESS: FieldDefinition)',
      '  Case  Kind__c on 1 row sent: left out of what the target shows the user the run writes as; hidden there or missing, its FieldDefinition could not tell',
      // A standard field no deploy brings: a feature, off in the target, gives it.
      '  Case  CurrencyIsoCode on 4 rows sent: the target has no such field: the feature that gives it is off there',
    ]);
  });

  it('says it of a dry run as what a run would leave out of the records it sends', () => {
    const lines = summaryLines(summary({ fieldsNotWritten: NOT_WRITTEN.slice(0, 1) }), true);

    expect(lines).toEqual(
      expect.arrayContaining([
        'fields a run would leave out of the records it sends, the target taking none of their values (1 object(s)):',
        '  Account  Legacy__c on 1 row to send: not in the target; deploy it there to copy its values',
      ]),
    );
  });

  it('says nothing of it when the target took every field, and keeps the key out of --json', () => {
    expect(summaryLines(summary({})).join('\n')).not.toContain('taking none of their values');
    expect(jsonResult(summary({}))).not.toHaveProperty('fieldsNotWritten');
  });

  it('gives each field under fieldsNotWritten in --json, with its reason and rows', () => {
    expect(jsonResult(summary({ fieldsNotWritten: NOT_WRITTEN })).fieldsNotWritten).toEqual(
      NOT_WRITTEN,
    );
  });
});

/** A field of a fake org: a text by its name, or what its describe says of it. */
type FakeField = string | { name: string; type: string; referenceTo?: string[] };

/** An object as a fake org describes it, every field createable unless told. */
function object(name: string, keyPrefix: string, fields: FakeField[]): DescribeSObjectResult {
  return {
    name,
    keyPrefix,
    createable: true,
    recordTypeInfos: [],
    childRelationships: [],
    fields: [
      { name: 'Id', type: 'id', createable: false, nillable: false },
      ...fields.map((field) => ({
        ...(typeof field === 'string' ? { name: field, type: 'string' } : field),
        createable: true,
        nillable: true,
      })),
    ].map((f) => ({ referenceTo: [], relationshipName: null, cascadeDelete: false, ...f })),
  } as unknown as DescribeSObjectResult;
}

const ROWS: Record<string, FakeRow[]> = {
  Account: [{ Id: ACCOUNT, Name: 'Example', Region__c: 'EMEA', Legacy__c: 'L-1' }],
};

/** Why an org refuses a record, or an update of one: its code, its words, and the field. */
interface Refusal {
  statusCode: string;
  message: string;
  fields: string[];
}

/**
 * An org holding the account above, or `rows`, a sandbox running nothing,
 * whose account has `fields`; its Tooling API lists `defines` of the account
 * in `FieldDefinition`, each statement it is sent kept in `toolingAsked`. Its
 * user has no View Encrypted Data. It refuses what `refuse` gives a reason for.
 */
function fakeOrg(
  fields: FakeField[],
  defines: string[],
  {
    rows = ROWS,
    refuse = () => undefined,
  }: {
    rows?: Record<string, FakeRow[]>;
    refuse?: (record: Record<string, unknown>) => Refusal | undefined;
  } = {},
) {
  const page = (records: unknown[]) => ({ totalSize: records.length, done: true, records });
  const describes: Record<string, DescribeSObjectResult> = {
    Account: object('Account', '001', fields),
  };
  const created: Array<Record<string, unknown>> = [];
  const toolingAsked: string[] = [];
  const conn = {
    sobject: (name: string) => ({
      describe: async () => describes[name],
      create: async (records: Array<Record<string, unknown>>) =>
        records.map((record) => {
          const refused = refuse(record);
          if (refused) return { success: false, errors: [refused] };
          created.push({ ...record });
          return { id: `00100000000090${created.length}AAA`, success: true, errors: [] };
        }),
      update: async (records: Array<Record<string, unknown>>) =>
        records.map((record) => {
          const refused = refuse(record);
          return refused
            ? { success: false, errors: [refused] }
            : { id: record['Id'], success: true, errors: [] };
        }),
    }),
    identity: async () => ({ user_id: '005000000000001AAA' }),
    describeGlobal: async () => ({ sobjects: [{ name: 'Account', keyPrefix: '001' }] }),
    query: async (soql: string) => {
      if (soql === 'SELECT Id, IsSandbox FROM Organization LIMIT 1') {
        return page([{ Id: '00D000000000002AAA', IsSandbox: true }]);
      }
      if (
        / FROM (FlowDefinitionView|DuplicateRule|UserSetupEntityAccess|RecordType) /.test(soql) ||
        soql.includes(" ProcessType = 'Workflow'")
      ) {
        return page([]);
      }
      if (soql === 'SELECT PermissionsViewEncryptedData FROM UserPermissionAccess') {
        return page([{ PermissionsViewEncryptedData: false }]);
      }
      const counted = /^SELECT COUNT\(\) FROM (\w+)$/.exec(soql);
      if (counted) return { totalSize: (rows[counted[1]] ?? []).length, done: true, records: [] };
      if (
        / WHERE CreatedById = | WHERE Id IN .*CreatedDate|CreatedDate.* WHERE Id IN /.test(soql)
      ) {
        return page([]);
      }
      return page(selectRows(rows, soql.replace(' ORDER BY Id', '')));
    },
    queryMore: async () => page([]),
    tooling: {
      query: async (soql: string) => {
        if (!soql.includes(' FROM FieldDefinition ')) return page([]);
        toolingAsked.push(soql);
        const names = /QualifiedApiName IN \((.*)\)$/.exec(soql)?.[1] ?? '';
        return page(
          names
            .split(', ')
            .map((quoted) => quoted.slice(1, -1))
            .filter((name) => defines.includes(name))
            .map((name) => ({ QualifiedApiName: name })),
        );
      },
      queryMore: async () => page([]),
    },
    request: async () => ({}),
    metadata: { read: async () => [] },
  };
  return { conn: conn as unknown as Connection, created, toolingAsked };
}

/** An apply of one forge resource, `example`, whose clone answered `answer`. */
function applyOf(answer: ForgeRunAnswer): EnvRunResult {
  const step = {
    resource: 'example',
    phase: 'run',
    run: 1,
    script: 'sandforge-clone',
    exitCode: 0,
    status: 'applied',
    objects: forgeRunCount(answer).objects,
    answer,
  };
  return {
    steps: [step],
    status: 'success',
    state: { serial: 2 },
  } as unknown as EnvRunResult;
}

describe('sandforge-clone, a target that shows fewer of the account’s fields than the source', () => {
  let printed: string[];
  let stdout: string;
  let orgs: Record<'SRC' | 'TGT', ReturnType<typeof fakeOrg>>;

  /** The source's account has two fields the target's describe leaves out: one it hides, one it lacks. */
  function withOrgs(): void {
    orgs = {
      SRC: fakeOrg(['Name', 'Region__c', 'Legacy__c'], ['Name', 'Region__c', 'Legacy__c']),
      TGT: fakeOrg(['Name'], ['Name', 'Region__c']),
    };
    vi.mocked(loadOrg).mockImplementation(async (alias) => ({
      alias,
      username: '',
      instanceUrl: `https://${alias.toLowerCase()}.example.com`,
      accessToken: 'token',
    }));
    vi.mocked(makeConn).mockImplementation((org) => orgs[org.alias as 'SRC' | 'TGT'].conn);
  }

  /** Clone the account; the exit code the command stopped on, if it stopped on one. */
  const run = (...extra: string[]): Promise<number | undefined> =>
    clone('--record', ACCOUNT, ...extra);

  async function clone(...extra: string[]): Promise<number | undefined> {
    try {
      await main([
        'node',
        'sandforge-clone.ts',
        '--source',
        'SRC',
        '--target',
        'TGT',
        '--skip-preflight',
        ...extra,
      ]);
      return undefined;
    } catch (err: unknown) {
      if (err instanceof ExitCalled) return err.code;
      throw err;
    }
  }

  beforeEach(() => {
    printed = [];
    stdout = '';
    vi.spyOn(console, 'log').mockImplementation((line: unknown) => {
      printed.push(String(line));
    });
    vi.spyOn(console, 'error').mockImplementation((line: unknown) => {
      printed.push(String(line));
    });
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      stdout += String(chunk);
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    vi.spyOn(process, 'exit').mockImplementation((code?: string | number | null) => {
      throw new ExitCalled(typeof code === 'number' ? code : undefined);
    });
    withOrgs();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('says on its dry run which fields the target would take none of, and why, asking the target’s FieldDefinition and not the source’s', async () => {
    expect(await run('--dry-run')).toBeUndefined();

    const at = printed.indexOf(
      'fields a run would leave out of the records it sends, the target taking none of their values (1 object(s)):',
    );
    expect(at).toBeGreaterThan(0);
    expect(printed.slice(at + 1, at + 3)).toEqual([
      '  Account  Legacy__c on 1 row to send: not in the target; deploy it there to copy its values',
      '  Account  Region__c on 1 row to send: hidden from the user the run writes as by field-level security; give that user Edit on it',
    ]);
    expect(orgs.TGT.toolingAsked).toHaveLength(1);
    expect(orgs.SRC.toolingAsked).toEqual([]);
    expect(orgs.TGT.created).toEqual([]);
  });

  it('writes the account without them, and gives them under result.fieldsNotWritten in --json', async () => {
    expect(await run('--json')).toBeUndefined();

    expect(orgs.TGT.created).toEqual([{ Name: 'Example' }]);
    const document = JSON.parse(stdout) as { result: { fieldsNotWritten?: unknown } };
    expect(document.result.fieldsNotWritten).toEqual([
      { objectApiName: 'Account', field: 'Legacy__c', reason: 'absent', rows: 1 },
      { objectApiName: 'Account', field: 'Region__c', reason: 'hidden', rows: 1 },
    ]);
  });

  // What an environment's `forge` resource is made of: the clone's own --json,
  // read by the plan and by the apply, which said nothing of these fields.
  it('has the plan of an environment name them, from what its dry run prints', async () => {
    expect(await run('--dry-run', '--json')).toBeUndefined();

    const counted = forgeDryRunCount(readForgeDryRun(stdout));
    expect(counted.refusal).toBeUndefined();
    expect(counted.notes).toEqual([
      'Account: would be sent without Legacy__c on 1 row: not in the target; deploy it there to copy its values',
      'Account: would be sent without Region__c on 1 row: hidden from the user the run writes as by field-level security; give that user Edit on it',
    ]);
  });

  it('has the apply of an environment name them under its step, and keep them in its --json, from the summary its run writes and prints', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fields-not-written-'));
    const summaryFile = join(dir, '1.summary.json');
    let kept: string;
    try {
      expect(await run('--json', '--summary', summaryFile)).toBeUndefined();
      kept = readFileSync(summaryFile, 'utf8');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }

    // The apply reads the file first, and what the run printed without one.
    const answer = readForgeRun(kept);
    expect(readForgeRun(stdout).result).toEqual(answer.result);
    const result = applyOf(answer);
    expect(forgeRunCount(answer).created).toBe(1);
    expect(runResultLines(result, 'apply')).toEqual([
      '',
      '  example run 1: exit 0, applied  Account 1 created',
      '      Account: sent without Legacy__c on 1 row: not in the target; deploy it there to copy its values',
      '      Account: sent without Region__c on 1 row: hidden from the user the run writes as by field-level security; give that user Edit on it',
      'apply: success; state serial 2',
    ]);
    // Of its --json, the clone's own words, under the key the clone gives them.
    const printedByTheClone = JSON.parse(stdout) as { result: { fieldsNotWritten: unknown } };
    expect(printedByTheClone.result.fieldsNotWritten).toHaveLength(2);
    expect(answer.result).toHaveProperty(
      'fieldsNotWritten',
      printedByTheClone.result.fieldsNotWritten,
    );
  });

  /**
   * Two accounts, the first with a value in each field: the user of the source
   * reads one masked, and the target refuses the others as each goes in, its
   * messages quoting what the row holds.
   */
  function withRefusals(): string[] {
    const PARTNER = '001000000000002AAA';
    const fields: FakeField[] = [
      'Name',
      'Phone__c',
      { name: 'Kind__c', type: 'picklist' },
      { name: 'Tax__c', type: 'encryptedstring' },
      { name: 'Partner__c', type: 'reference', referenceTo: ['Account'] },
    ];
    const empty = { Phone__c: null, Kind__c: null, Tax__c: null, Partner__c: null };
    const rows: Record<string, FakeRow[]> = {
      Account: [
        {
          Id: ACCOUNT,
          Name: 'Example',
          Phone__c: '555 0100',
          Kind__c: 'Private kind',
          Tax__c: '****5678',
          Partner__c: PARTNER,
        },
        { Id: PARTNER, Name: 'Partner', ...empty },
      ],
    };
    const refusals: Refusal[] = [
      {
        statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
        message: 'Jane Doe has this number',
        fields: ['Phone__c'],
      },
      {
        statusCode: 'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST',
        message: 'bad value for restricted picklist field: Private kind',
        fields: ['Kind__c'],
      },
      {
        statusCode: 'FIELD_FILTER_VALIDATION_EXCEPTION',
        message: 'Value does not match filter criteria.',
        fields: ['Partner__c'],
      },
    ];
    orgs = {
      SRC: fakeOrg(fields, [], { rows }),
      TGT: fakeOrg(fields, [], {
        refuse: (record) => refusals.find(({ fields: [field] }) => Boolean(record[field])),
      }),
    };
    return ['--object', 'Account', '--where', `Id IN ('${ACCOUNT}', '${PARTNER}')`, '--json'];
  }

  it('has the apply name the fields read masked, and those the org refused the value of, without its messages, which its --json keeps', async () => {
    await clone(...withRefusals());

    const answer = readForgeRun(stdout);
    const lines = runResultLines(applyOf(answer), 'apply');
    expect(lines.filter((line) => line.includes('without'))).toEqual([
      '      Account: sent without Tax__c: encrypted and read masked: the user the source is read as lacks View Encrypted Data, and the masks are not copied',
      "      Account: written without Phone__c on 1 row: a validation rule refused it; --json gives the org's message",
      "      Account: written without Kind__c on 1 row: a restricted picklist refused its value; --json gives the org's message",
      '      Account: written without Partner__c on 1 row: a lookup filter refused the record it names',
    ]);
    // The apply's lines end in the log of a pipeline, which others read.
    expect(lines.join('\n')).not.toMatch(/Jane Doe|Private kind|Value does not match|001000/);

    const printed = JSON.parse(stdout) as {
      result: Record<string, unknown> & {
        lookupsLeftEmptyByFilter: Array<{ recordIds?: string[] }>;
      };
    };
    expect(answer.result.encryptedFieldsLeftOut).toEqual([
      { objectApiName: 'Account', fields: ['Tax__c'] },
    ]);
    for (const key of ['encryptedFieldsLeftOut', 'writtenWithoutFields']) {
      expect(answer.result).toHaveProperty(key, printed.result[key]);
    }
    expect(answer.result.lookupsLeftEmptyByFilter).toEqual(
      printed.result.lookupsLeftEmptyByFilter.map(({ recordIds: _ids, ...lookup }) => lookup),
    );
  });

  it('has the plan name the fields read masked: what the org would refuse, no dry run knows', async () => {
    await clone(...withRefusals(), '--dry-run');

    expect(forgeDryRunCount(readForgeDryRun(stdout)).notes).toEqual([
      'Account: would be sent without Tax__c: encrypted and read masked: the user the source is read as lacks View Encrypted Data, and the masks are not copied',
    ]);
  });
});

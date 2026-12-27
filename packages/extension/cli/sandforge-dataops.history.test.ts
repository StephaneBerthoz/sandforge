import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

// What the org runs as a masking writes its records: nothing.
vi.mock('../src/modules/forge/TargetAutomationReader.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/modules/forge/TargetAutomationReader.js')>()),
  TargetAutomationReader: class {
    read(_orgId: string, objects: readonly string[]) {
      return Promise.resolve({
        objectsRead: [...objects],
        objects: [],
        unread: [],
        conditionsNotRead: 0,
        conditionsBound: 0,
        requests: 0,
      });
    }
  },
}));
vi.mock('./sfSession.js', () => ({ loadOrg: vi.fn() }));
vi.mock('../src/core/connection/AuthProvider.js', () => ({
  AuthProvider: class {
    validateConnection = validateConnection;
  },
}));
vi.mock('../src/core/connection/ConnectionHelper.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/core/connection/ConnectionHelper.js')>()),
  getJsforceConnection: vi.fn(),
}));

const validateConnection = vi.hoisted(() => vi.fn());

import { loadOrg } from './sfSession.js';
import { getJsforceConnection } from '../src/core/connection/ConnectionHelper.js';
import {
  historyLines,
  historyRefusedLine,
  main,
  parseArgs,
  resultLines,
} from './sandforge-dataops';

/**
 * `sandforge dataops anonymize --purge-history`: what field history keeps of
 * the fields a run masks, said before it writes, in a dry run as before the
 * question; and the delete of those lines, refused before anything is written
 * where the user may not make it.
 */

class ExitCalled extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${String(code)})`);
  }
}

function argv(...args: string[]): string[] {
  return ['node', 'sandforge-dataops.ts', ...args];
}

const CONTACT_FIELDS = [
  'Id',
  'FirstName',
  'LastName',
  'Email',
  'Phone',
  'MailingStreet',
  'MailingCity',
  'MailingPostalCode',
  'CreatedDate',
];

/** Two contacts whose history tracks Email, each with a line holding the address it had. */
function trackingOrg(deletable: boolean) {
  const rows = [1, 2].map((n) => ({
    Id: `003${String(n).padStart(15, '0')}`,
    FirstName: `First${n}`,
    LastName: `Last${n}`,
    Email: `person${n}@example.com`,
    Phone: `+33 1 00 00 0${n}`,
    MailingStreet: `${n} rue Example`,
    MailingCity: 'Example City',
    MailingPostalCode: '75000',
    // Long before any run.
    CreatedDate: '2026-01-05T09:00:00.000+0000',
  }));
  const lines = rows.map((r, i) => ({
    Id: `017${String(i + 1).padStart(15, '0')}`,
    ContactId: r.Id,
    Field: 'Email',
  }));
  const query = vi.fn(async (soql: string) => {
    if (soql === 'SELECT Id FROM Organization') {
      return { records: [{ Id: '00D000000000001AAA' }], done: true, totalSize: 1 };
    }
    if (soql.includes('IsDeleted = true')) return { records: [], done: true, totalSize: 0 };
    if (soql.includes('FROM ContactHistory')) {
      const found = lines.filter((l) => soql.includes(`'${l.Field}'`));
      return soql.startsWith('SELECT COUNT() ')
        ? { records: [], done: true, totalSize: found.length }
        : { records: found.map((l) => ({ Id: l.Id })), done: true, totalSize: found.length };
    }
    if (soql.startsWith('SELECT COUNT() '))
      return { records: [], done: true, totalSize: rows.length };
    const fields = /^SELECT (.+?) FROM /.exec(soql)?.[1].split(', ') ?? [];
    // None is created while a run goes.
    const read = soql.includes('CreatedDate >= ') ? [] : rows;
    const records = read.map((r) =>
      Object.fromEntries(fields.map((f) => [f, (r as Record<string, unknown>)[f]])),
    );
    return { records, done: true, totalSize: records.length };
  });
  const update = vi.fn(async (batch: Array<Record<string, unknown>>) =>
    batch.map((sent) => ({ success: true, id: sent.Id })),
  );
  const destroy = vi.fn(async (_type: string, ids: string[]) =>
    ids.map((id) => {
      const at = lines.findIndex((l) => l.Id === id);
      if (at >= 0) lines.splice(at, 1);
      return { id, success: true, errors: [] };
    }),
  );
  vi.mocked(getJsforceConnection).mockResolvedValue({
    query,
    queryMore: vi.fn(),
    describe: vi.fn(async (name: string) =>
      name === 'ContactHistory'
        ? { name, deletable, fields: [] }
        : {
            name: 'Contact',
            label: 'Contact',
            createable: true,
            updateable: true,
            deletable: true,
            queryable: true,
            fields: CONTACT_FIELDS.map((f) => ({
              name: f,
              label: f,
              type: f === 'Id' ? 'id' : 'string',
              createable: f !== 'Id' && f !== 'CreatedDate',
              updateable: f !== 'Id' && f !== 'CreatedDate',
              permissionable: f !== 'Id' && f !== 'CreatedDate',
            })),
            recordTypeInfos: [],
            childRelationships: [
              { childSObject: 'ContactHistory', field: 'ContactId', relationshipName: 'Histories' },
            ],
          },
    ),
    sobject: vi.fn(() => ({ update, upsert: update })),
    destroy,
    tooling: {
      query: vi.fn(async (soql: string) => ({
        done: true,
        records: soql.includes("'Contact'")
          ? CONTACT_FIELDS.map((f) => ({
              QualifiedApiName: f,
              IsFieldHistoryTracked: f === 'Email',
            }))
          : [],
      })),
      queryMore: vi.fn(),
    },
    soap: { undelete: vi.fn(async () => []) },
  } as never);
  return { update, destroy, lines };
}

describe('sandforge-dataops --purge-history', () => {
  let stdout: string;
  let stderr: string;
  let store: string;

  beforeEach(() => {
    vi.clearAllMocks();
    stdout = '';
    stderr = '';
    store = mkdtempSync(join(tmpdir(), 'sandforge-dataops-history-'));
    process.exitCode = undefined;
    vi.spyOn(process, 'exit').mockImplementation((code?: string | number | null) => {
      throw new ExitCalled(typeof code === 'number' ? code : undefined);
    });
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      stdout += String(chunk);
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
      stderr += String(chunk);
      return true;
    });
    vi.mocked(loadOrg).mockResolvedValue({
      alias: 'ORG',
      username: 'user@example.com',
      instanceUrl: 'https://org.example.com',
      accessToken: 'token',
    });
    validateConnection.mockResolvedValue({
      userId: '005000000000001AAA',
      username: 'user@example.com',
      displayName: 'User',
      orgId: '00D000000000001AAA',
      orgName: 'Example',
      orgType: 'Developer Edition',
      isSandbox: false,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.exitCode = undefined;
    rmSync(store, { recursive: true, force: true });
  });

  function refuse(...args: string[]): { code: number | undefined; message: string } {
    try {
      parseArgs(argv(...args));
    } catch (err: unknown) {
      if (err instanceof ExitCalled) return { code: err.code, message: stderr };
      throw err;
    }
    return { code: undefined, message: stderr };
  }

  async function run(...args: string[]): Promise<number | undefined> {
    try {
      await main(argv(...args, '--store', store));
    } catch (err: unknown) {
      if (err instanceof ExitCalled) return err.code;
      throw err;
    }
    return typeof process.exitCode === 'number' ? process.exitCode : undefined;
  }

  const line = [
    'anonymize',
    '--org',
    'ORG',
    '--object',
    'Contact',
    '--template',
    'tpl-gdpr-standard',
  ];

  it('reads --purge-history with a run, a dry run and a resume, and refuses it with a restore or an abandon', () => {
    expect(parseArgs(argv(...line, '--purge-history')).purgeHistory).toBe(true);
    expect(parseArgs(argv(...line)).purgeHistory).toBe(false);
    expect(parseArgs(argv(...line, '--dry-run', '--purge-history')).mode).toBe('dry-run');
    expect(parseArgs(argv(...line, '--resume', '--purge-history')).purgeHistory).toBe(true);
    expect(refuse('anonymize', '--org', 'ORG', '--restore', 'snap', '--purge-history')).toEqual({
      code: 2,
      message: expect.stringContaining('--purge-history'),
    });
    expect(refuse(...line, '--abandon', '--purge-history').code).toBe(2);
  });

  it('says in a dry run what field history keeps of the fields a run masks, and that a run asking to delete it would be refused: exit 1', async () => {
    const { update, destroy } = trackingOrg(false);

    const code = await run(...line, '--dry-run', '--purge-history');

    expect(code).toBe(1);
    expect(stdout).toContain(
      '  Contact: its field history (ContactHistory) keeps Email; 2 line(s) already hold their ' +
        'values for these records',
    );
    expect(stdout).toContain('Enable Delete from Field History');
    expect(stdout).toContain('a run would be refused: Nothing was written');
    expect(stdout).toContain('HISTORY_NOT_DELETABLE');
    expect(update).not.toHaveBeenCalled();
    expect(destroy).not.toHaveBeenCalled();

    // Its code where a pipeline reads it, beside the sentence.
    stdout = '';
    expect(await run(...line, '--dry-run', '--purge-history', '--json')).toBe(1);
    expect(JSON.parse(stdout)).toMatchObject({
      wouldBeRefusedCodes: ['HISTORY_NOT_DELETABLE'],
      wouldBeRefused: [expect.stringContaining('Enable Delete from Field History')],
    });
  });

  it('refuses a run with --purge-history the user may not make before it asks or writes: exit 1', async () => {
    const { update } = trackingOrg(false);

    const code = await run(...line, '--purge-history', '--yes');

    expect(code).toBe(1);
    expect(stderr).toContain('HISTORY_NOT_DELETABLE');
    expect(update).not.toHaveBeenCalled();
  });

  it('masks, then deletes the lines of field history of what it masked, and says the counts', async () => {
    const { update, lines } = trackingOrg(true);

    const code = await run(...line, '--purge-history', '--yes');

    expect(code).toBeUndefined();
    expect(update).toHaveBeenCalled();
    expect(lines).toEqual([]);
    expect(stdout).toContain('field history ContactHistory         deleted 2  refused 0  left 0');
  });
});

describe('historyLines and historyRefusedLine', () => {
  const contact = {
    objectApiName: 'Contact',
    historyObject: 'ContactHistory',
    trackedFields: ['Email', 'Phone'],
    rows: 12,
    atLeast: true as const,
    deletable: true,
  };

  it('says at least past the records counted, and whether --purge-history deletes them', () => {
    expect(historyLines([contact], false)).toEqual([
      '  Contact: its field history (ContactHistory) keeps Email, Phone; at least 12 line(s) ' +
        'already hold their values for these records; a run adds a line per record and field it ' +
        'changes, the original value with it',
      '    --purge-history would delete those lines of the records it masks, for good',
    ]);
    expect(historyLines([contact], true)[1]).toContain('--purge-history deletes those lines');
    expect(historyLines(undefined, true)).toEqual([]);
  });

  it('says what the org would not tell, and refuses a delete only where it was asked and cannot be made', () => {
    const unread = { ...contact, trackedFields: [], deletable: false, unread: 'View Setup' };
    const lines = historyLines([unread], false);
    expect(lines[1]).toBe('    not read: View Setup');
    expect(lines[2]).toContain('Enable Delete from Field History');
    expect(historyRefusedLine([unread], false)).toBeUndefined();
    expect(historyRefusedLine([contact], true)).toBeUndefined();
    expect(historyRefusedLine([unread], true)).toMatch(/HISTORY_NOT_DELETABLE\)$/);
  });
});

describe('a field tracked without its value', () => {
  // A long text or a rich text: the org writes its line with no old value nor new.
  const caseHistory = {
    objectApiName: 'Case',
    historyObject: 'CaseHistory',
    trackedFields: [],
    withoutValue: ['Description'],
    rows: 0,
    deletable: false,
  };

  it('says it tracked without its value, and neither a delete nor the two gestures', () => {
    expect(historyLines([caseHistory], true)).toEqual([
      '  Case: its field history (CaseHistory): Description is tracked without its value; 0 ' +
        'line(s) already hold their values for these records; a run adds a line per record and ' +
        'field it changes, with no value in it',
    ]);
    expect(historyRefusedLine([caseHistory], true)).toBeUndefined();
  });

  it('says it beside the fields tracked with their value', () => {
    const lines = historyLines(
      [{ ...caseHistory, trackedFields: ['SuppliedEmail'], deletable: true }],
      false,
    );
    expect(lines[0]).toContain('keeps SuppliedEmail');
    expect(lines[1]).toBe(
      '    Description is tracked without its value: its lines hold none, and are neither counted ' +
        'nor deleted',
    );
  });
});

describe('resultLines', () => {
  it('says the lines of field history a run deleted, refused, left and did not reach', () => {
    const lines = resultLines(
      {
        message: 'Anonymization completed: 2 records processed.',
        objects: [],
        history: {
          purge: true,
          objects: [
            {
              objectApiName: 'Contact',
              historyObject: 'ContactHistory',
              trackedFields: ['Email'],
              deleted: 4,
              refused: 1,
              left: 1,
              notReached: 2,
            },
          ],
        },
      },
      (id) => `restore ${id}`,
    );
    expect(lines).toContain(
      '  field history ContactHistory         deleted 4  refused 1  left 1  not reached 2 masked record(s)',
    );
  });
});

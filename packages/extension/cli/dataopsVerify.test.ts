import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { hostname, tmpdir } from 'node:os';
import { createHash } from 'node:crypto';

import { FIELDS_NOT_RECORDED, type MaskingVerification } from '@sandforge/shared';

// Nothing fires as the masking writes: an org without flows or triggers.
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
    validateConnection = vi.fn(async () => ({
      userId: '005000000000001AAA',
      username: 'user@example.com',
      displayName: 'User',
      orgId: '00D000000000001AAA',
      orgName: 'Example',
      orgType: 'Developer Edition',
      isSandbox: true,
    }));
  },
}));
vi.mock('../src/core/connection/ConnectionHelper.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/core/connection/ConnectionHelper.js')>()),
  getJsforceConnection: vi.fn(),
}));

import { keepPageSyncRun } from '../src/test/pageSyncRun.js';
import { loadOrg } from './sfSession.js';
import { getJsforceConnection } from '../src/core/connection/ConnectionHelper.js';
import { MaskingCheckpointStore } from '../src/modules/dataops/MaskingCheckpointStore.js';
import { askedOfMasking } from '../src/modules/dataops/maskingLine.js';
import { storageWrittenDirOf } from '../src/modules/forge/storageWritten.js';
import { openMasking } from '../src/test/openMasking.js';
import { fileConfigStore } from './fileConfigStore.js';
import { main, parseArgs } from './sandforge-dataops';
import {
  attestationFormatOf,
  parseVerifyArgs,
  verificationExitCode,
  verificationLines,
} from './dataopsVerify';

/** Thrown in place of `process.exit` so a test can read the code it was given. */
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
  'Description',
  'CreatedDate',
];

function contactsOf(count: number): Array<Record<string, unknown>> {
  return Array.from({ length: count }, (_, i) => ({
    Id: `003${String(i + 1).padStart(12, '0')}`,
    FirstName: `Prenom${i + 1}`,
    LastName: `Nom${i + 1}`,
    Email: `person${i + 1}@corp-sample.test`,
    Phone: `+33 6 12 34 56 ${String(i + 10).padStart(2, '0')}`,
    MailingStreet: `${i + 1} rue Example`,
    MailingCity: 'Example City',
    // Not five digits: a run's id holds the time in milliseconds, and may hold them.
    MailingPostalCode: 'SW1A 1AA',
    Description: null,
    // Long before any run.
    CreatedDate: '2026-01-05T09:00:00.000+0000',
  }));
}

/** The objects whose records may be tied to a contact. */
const TIED_TO_CONTACTS = ['Task', 'Event', 'Case', 'EmailMessage', 'EmailMessageRelation'];

/**
 * An org of contacts, read and written as Salesforce does; `keeps` names
 * fields of a record an update leaves as they were, as a flow writing them
 * back would; `beside` holds the records of other objects, found by a lookup.
 */
function orgOf(
  rows: Array<Record<string, unknown>>,
  keeps: Record<string, string[]> = {},
  beside: Record<string, Array<Record<string, unknown>>> = {},
) {
  /** The records of another object a statement finds: those of a lookup, or every one it counts. */
  const besideOf = (object: string, soql: string) => {
    const [, field, list] = /\b(\w+) IN \(([^)]*)\)/.exec(soql) ?? [];
    const found = (beside[object] ?? []).filter(
      (row) => field === undefined || !(field in row) || list!.includes(`'${String(row[field])}'`),
    );
    const fields = /^SELECT (.+?) FROM /.exec(soql)![1]!.split(', ');
    if (fields[0]!.startsWith('COUNT_DISTINCT(')) {
      return { records: [{ tied: found.length }], done: true, totalSize: 1 };
    }
    return {
      records: found.map((r) => Object.fromEntries(fields.map((f) => [f, r[f] ?? null]))),
      done: true,
      totalSize: found.length,
    };
  };
  const kept = (soql: string): Array<Record<string, unknown>> => {
    const after = /\bId > '(\w+)'/.exec(soql)?.[1];
    const inList = /\bId IN \(([^)]*)\)/.exec(soql)?.[1];
    const ids = inList?.split(',').map((id) => id.trim().replace(/'/g, ''));
    const since = /\bCreatedDate >= (\S+)/.exec(soql)?.[1];
    return rows.filter(
      (r) =>
        (since === undefined || Date.parse(String(r.CreatedDate)) >= Date.parse(since)) &&
        (after === undefined || String(r.Id) > after) &&
        (ids === undefined || ids.includes(String(r.Id))),
    );
  };
  const query = vi.fn(async (soql: string) => {
    if (soql === 'SELECT Id FROM Organization') {
      return { records: [{ Id: '00D000000000001AAA' }], done: true, totalSize: 1 };
    }
    if (soql.includes('IsDeleted = true')) return { records: [], done: true, totalSize: 0 };
    const of = / FROM (\w+)/.exec(soql)?.[1] ?? '';
    if (TIED_TO_CONTACTS.includes(of)) return besideOf(of, soql);
    if (soql.startsWith('SELECT COUNT() ')) {
      return { records: [], done: true, totalSize: kept(soql).length };
    }
    const fields = /^SELECT (.+?) FROM /.exec(soql)?.[1].split(', ') ?? [];
    const limit = Number(/\bLIMIT (\d+)/.exec(soql)?.[1] ?? rows.length);
    const records = kept(soql)
      .slice(0, limit)
      .map((r) => Object.fromEntries(fields.map((f) => [f, r[f] ?? null])));
    return { records, done: true, totalSize: records.length };
  });
  const write = (batch: Array<Record<string, unknown>>) =>
    batch.map((sent) => {
      const row = rows.find((r) => r.Id === sent.Id) ?? {};
      const left = keeps[String(sent.Id)] ?? [];
      Object.assign(
        row,
        Object.fromEntries(Object.entries(sent).filter(([field]) => !left.includes(field))),
      );
      return { success: true, id: sent.Id };
    });
  const update = vi.fn(async (batch: Array<Record<string, unknown>>) => write(batch));
  vi.mocked(getJsforceConnection).mockResolvedValue({
    query,
    queryMore: vi.fn(),
    describe: vi.fn(async (object: string) => ({
      name: TIED_TO_CONTACTS.includes(object) ? object : 'Contact',
      label: 'Contact',
      createable: true,
      updateable: true,
      deletable: true,
      queryable: true,
      fields: (TIED_TO_CONTACTS.includes(object)
        ? [
            ...['Id', 'Subject', 'Description', 'SuppliedEmail', 'ToAddress'],
            ...(object === 'Task' ? ['WhoId'] : []),
          ]
        : CONTACT_FIELDS
      ).map((name) => ({
        name,
        label: name,
        ...(name === 'WhoId' ? { referenceTo: ['Contact', 'Lead'] } : {}),
        type:
          name === 'Id'
            ? 'id'
            : name === 'Email'
              ? 'email'
              : name === 'Description'
                ? 'textarea'
                : name === 'WhoId'
                  ? 'reference'
                  : 'string',
        createable: name !== 'Id' && name !== 'CreatedDate',
        updateable: name !== 'Id' && name !== 'CreatedDate',
        permissionable: name !== 'Id' && name !== 'CreatedDate',
      })),
      recordTypeInfos: [],
      childRelationships: [],
    })),
    sobject: vi.fn(() => ({ update, upsert: update })),
    soap: { undelete: vi.fn(async () => []) },
    limitInfo: {},
  } as never);
}

/** A verification as the module gives it, for the lines and the exit code. */
function verificationOf(overrides: Partial<MaskingVerification> = {}): MaskingVerification {
  return {
    verificationId: 'v-1',
    backupId: 'run-1-snapshot',
    from: 'snapshot',
    org: { name: 'ORG', type: 'Sandbox' },
    template: { id: 'tpl-gdpr-standard', name: 'GDPR Standard' },
    rules: [{ objectApiName: 'Contact', fieldApiName: 'Email', method: 'fake' }],
    keptAt: '2026-12-01T10:00:00.000Z',
    runId: 'run-1',
    objects: [
      {
        objectApiName: 'Contact',
        kept: 2,
        verified: 2,
        gone: 0,
        notRead: 0,
        fields: [
          {
            fieldApiName: 'Email',
            method: 'fake',
            compared: 2,
            left: 1,
            asItsRuleWrites: 0,
            leftIds: ['003000000000001AAA'],
          },
        ],
        elsewhere: [
          { fieldApiName: 'Description', as: 'email', records: 1, ids: ['003000000000002AAA'] },
        ],
        textFields: 3,
      },
    ],
    totals: {
      kept: 2,
      verified: 2,
      valuesLeft: 1,
      foundElsewhere: 1,
      gone: 0,
      notRead: 0,
      notKept: 0,
      historyLeft: 0,
    },
    reads: { requests: 2, maxRequests: 1000, stoppedAtBound: false, durationMs: 1200 },
    verdict: 'left',
    verifiedAt: '2026-12-02T08:00:00.000Z',
    history: null,
    ...overrides,
  };
}

describe('sandforge dataops verify', () => {
  let stdout: string;
  let stderr: string;
  let store: string;

  beforeEach(() => {
    vi.clearAllMocks();
    stdout = '';
    stderr = '';
    store = mkdtempSync(join(tmpdir(), 'sandforge-verify-test-'));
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
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.exitCode = undefined;
    rmSync(store, { recursive: true, force: true });
  });

  async function run(...args: string[]): Promise<number | undefined> {
    try {
      await main(argv(...args, '--store', store));
    } catch (err: unknown) {
      if (err instanceof ExitCalled) return err.code;
      throw err;
    }
    return typeof process.exitCode === 'number' ? process.exitCode : undefined;
  }

  function refused(parse: () => unknown): number | undefined {
    try {
      parse();
    } catch (err: unknown) {
      if (err instanceof ExitCalled) return err.code;
      throw err;
    }
    return undefined;
  }

  /** Mask the contacts with GDPR Standard; the snapshot the run printed. */
  async function maskAll(...extra: string[]): Promise<string> {
    const code = await run(
      'anonymize',
      '--org',
      'ORG',
      '--object',
      'Contact',
      '--template',
      'tpl-gdpr-standard',
      '--yes',
      ...extra,
    );
    const snapshot = /--restore (\S+-snapshot)/.exec(stdout)?.[1];
    if (!snapshot) throw new Error(`No snapshot printed (exit ${String(code)}): ${stdout}`);
    return snapshot;
  }

  describe('its line', () => {
    it('reads the org, the backup, the bound and where the attestation goes', () => {
      expect(
        parseVerifyArgs(
          argv(
            'verify',
            '--org',
            'ORG',
            '--backup',
            'run-1-snapshot',
            '--out',
            'a.md',
            '--max-requests',
            '50',
          ),
        ),
      ).toMatchObject({
        org: 'ORG',
        backup: 'run-1-snapshot',
        out: 'a.md',
        maxRequests: 50,
        json: false,
      });
    });

    it('refuses a line with no backup, an attestation of another format, or no number of requests', () => {
      expect(refused(() => parseVerifyArgs(argv('verify', '--org', 'ORG')))).toBe(2);
      expect(
        refused(() =>
          parseVerifyArgs(argv('verify', '--org', 'ORG', '--backup', 'b', '--out', 'a.txt')),
        ),
      ).toBe(2);
      expect(
        refused(() =>
          parseVerifyArgs(argv('verify', '--org', 'ORG', '--backup', 'b', '--max-requests', '0')),
        ),
      ).toBe(2);
      expect(stderr).toContain('a .md or a .json file');
    });

    it('refuses --verify with what masks nothing, and --out without --verify', () => {
      const base = ['anonymize', '--org', 'ORG', '--template', 'tpl-gdpr-standard'];
      expect(refused(() => parseArgs(argv(...base, '--dry-run', '--verify')))).toBe(2);
      expect(refused(() => parseArgs(argv(...base, '--out', 'a.json')))).toBe(2);
      expect(parseArgs(argv(...base, '--verify', '--out', 'a.json'))).toMatchObject({
        verify: true,
        out: 'a.json',
      });
    });

    it('names an attestation’s format by its extension', () => {
      expect(attestationFormatOf('x.MD')).toBe('markdown');
      expect(attestationFormatOf('x.json')).toBe('json');
      expect(attestationFormatOf('x.csv')).toBeUndefined();
    });
  });

  describe('what it says', () => {
    it('names each value left and each value found elsewhere, with the Ids of their records', () => {
      const lines = verificationLines(verificationOf());

      expect(lines).toContain('    Email: 1 value(s) left of 2 compared — 003000000000001AAA');
      expect(lines).toContain(
        '    found elsewhere: Description (email address) on 1 record(s) — 003000000000002AAA',
      );
      expect(lines.at(-1)).toBe(
        'Values left: records still hold a value they held before the masking, in a field, in ' +
          'their field history or in their feed.',
      );
    });

    it('says of a snapshot whose records are gone that there is nothing to compare them with', () => {
      // A code alone read as an org that refused the read.
      const [object] = verificationOf().objects;
      const lines = verificationLines(
        verificationOf({
          verdict: 'incomplete',
          objects: [
            {
              ...object!,
              verified: 0,
              notRead: 2,
              notReadCode: 'NOT_ON_THIS_MACHINE',
              fields: [],
              elsewhere: [],
            },
          ],
        }),
      );

      expect(lines).toContain(
        '    the values the snapshot kept of these records are no longer on this machine: there is ' +
          'nothing to compare them with',
      );
      expect(verificationLines(verificationOf()).join('\n')).not.toContain('nothing to compare');
    });

    it('says what the field history still holds, per object', () => {
      const lines = verificationLines(
        verificationOf({
          history: [
            { objectApiName: 'Contact', historyObject: 'ContactHistory', left: 3 },
            { objectApiName: 'Lead', notTracked: true },
            { objectApiName: 'Case', historyObject: 'CaseHistory', unread: 'MAX_REQUESTS' },
          ],
        }),
      );

      expect(lines).toContain(
        '  field history of Contact: 3 line(s) of ContactHistory still hold a value of a masked field',
      );
      expect(lines).toContain('  field history of Lead: none kept');
      expect(lines).toContain('  field history of Case: not read (MAX_REQUESTS)');
    });

    it('says of a clone its copies against the org copied from, and what still reaches someone', () => {
      const [object] = verificationOf().objects;
      const lines = verificationLines(
        verificationOf({
          from: 'clone',
          backupId: 'summary.json',
          runId: 'summary.json',
          source: { name: 'SOURCE', type: 'Sandbox' },
          anonymizationMode: 'everything',
          objects: [
            {
              ...object!,
              sourceGone: 1,
              changedInSource: 2,
              reachable: [
                { fieldApiName: 'Phone', as: 'phone', records: 1, ids: ['003000000000002AAA'] },
              ],
            },
          ],
        }),
      );

      expect(lines[0]).toBe(
        'verify the values of summary.json (a clone of SOURCE, mode everything) in ORG',
      );
      expect(lines).toContain(
        '  Contact: 2 copied, 2 verified, 0 gone from the copy, 0 not read, 1 gone from the ' +
          'source, 2 changed in the source since the run',
      );
      expect(lines).toContain(
        '    reaches someone: Phone (phone number) on 1 record(s) — 003000000000002AAA',
      );
      expect(lines.at(-1)).toBe(
        'Values left: copies still hold a value of their source record, in an anonymized field ' +
          'or in another text field, or an address or a number that reaches someone.',
      );
    });

    it('says why the copies of an object a clone’s summary names no field of were not compared', () => {
      const lines = verificationLines(
        verificationOf({
          from: 'clone',
          backupId: 'summary.json',
          runId: 'summary.json',
          source: { name: 'SOURCE' },
          objects: [
            {
              objectApiName: 'Invoice__c',
              kept: 3,
              verified: 0,
              gone: 0,
              notRead: 3,
              notReadCode: FIELDS_NOT_RECORDED,
              fields: [],
              elsewhere: [],
              textFields: 0,
            },
          ],
          verdict: 'incomplete',
        }),
      );

      expect(lines).toContain(
        '  Invoice__c: 3 copied, 0 verified, 0 gone from the copy, 3 not read ' +
          '(FIELDS_NOT_RECORDED), 0 gone from the source, 0 changed in the source since the run',
      );
      expect(lines).toContain(
        '    not compared: the summary does not name the fields the run anonymized of it as it ' +
          'wrote it, which a summary names from SandForge 1.88.0 on',
      );
    });

    it('ends 0 on a clean verification and 1 on values left or records not read', () => {
      expect(verificationExitCode(verificationOf({ verdict: 'clean' }))).toBe(0);
      expect(verificationExitCode(verificationOf({ verdict: 'left' }))).toBe(1);
      expect(verificationExitCode(verificationOf({ verdict: 'incomplete' }))).toBe(1);
    });
  });

  it('verifies a complete masking to no value left, and ends 0', async () => {
    orgOf(contactsOf(4));
    const snapshot = await maskAll();
    stdout = '';

    const code = await run('verify', '--org', 'ORG', '--backup', snapshot);

    expect(code).toBeUndefined();
    expect(stdout).toContain('Contact: 4 kept, 4 verified, 0 gone since, 0 not read');
    expect(stdout).toContain('No value left');
    expect(stdout).not.toContain('stopped before');
  });

  it('ends 0 on the masking it was asked for, and says the tasks, the cases and the emails that still name the people masked', async () => {
    const [first] = contactsOf(1);
    const contact = first!.Id;
    orgOf(
      contactsOf(2),
      {},
      {
        Task: [
          { Id: '00T000000000001', WhoId: contact, Subject: 'Call', Description: 'Prenom1 Nom1' },
        ],
        Case: [{ Id: '500000000000001', ContactId: contact, SuppliedEmail: first!.Email }],
        EmailMessageRelation: [
          { Id: '0Mr000000000001', RelationId: contact, EmailMessageId: '02s000000000001' },
        ],
        EmailMessage: [{ Id: '02s000000000001', ToAddress: first!.Email }],
      },
    );
    const snapshot = await maskAll();
    stdout = '';
    const json = join(store, 'attestation.json');

    expect(
      await run('verify', '--org', 'ORG', '--backup', snapshot, '--out', json),
    ).toBeUndefined();

    expect(stdout).toContain("Description (person's name) on 1 record(s) — 00T000000000001");
    expect(stdout).toContain('SuppliedEmail (email address) on 1 record(s) — 500000000000001');
    expect(stdout).toContain('ToAddress (email address) on 1 record(s) — 02s000000000001');
    expect(stdout).toContain('still hold a name, an address or a number it took away: 1 Task, 1');
    expect(stdout).toContain('Salesforce lets no one change an email sent or received');
    // Said with the verdict, never in its place.
    expect(stdout).toContain('No value left in the records masked');
    const attested = readFileSync(json, 'utf8');
    expect(JSON.parse(attested)).toMatchObject({
      verdict: 'clean',
      tied: [
        { objectApiName: 'Task', holding: 1 },
        { objectApiName: 'Case', holding: 1 },
        { objectApiName: 'EmailMessageRelation', holding: 0 },
        { objectApiName: 'EmailMessage', holding: 1 },
      ],
    });
    for (const text of [String(first!.Email), 'Prenom1', '00T000000000001']) {
      expect(attested).not.toContain(text);
    }
  });

  it('finds, in the tasks of someone masked, their last name alone, and after a title in those of anyone', async () => {
    const people = contactsOf(2);
    Object.assign(people[0]!, { FirstName: 'Astrid', LastName: 'Lindqvist' });
    Object.assign(people[1]!, { FirstName: 'Marta', LastName: 'Okafor' });
    const [astrid, marta] = people.map((row) => row.Id);
    const task = (n: number, WhoId: unknown, Description: string) => ({
      Id: `00T00000000000${n}`,
      WhoId,
      Description,
    });
    orgOf(
      people,
      {},
      {
        Task: [
          task(1, astrid, 'Lindqvist signale un colis perdu'),
          task(2, marta, 'Rappeler Mme Lindqvist'),
          task(3, marta, 'Commande de cinq bancs'),
        ],
      },
    );
    const snapshot = await maskAll();
    stdout = '';

    expect(await run('verify', '--org', 'ORG', '--backup', snapshot)).toBeUndefined();

    expect(stdout).toContain(
      "Description (person's name) on 2 record(s) — 00T000000000001, 00T000000000002",
    );
  });

  it('ends 1 on a value a flow wrote back, and writes an attestation with no value and no Id', async () => {
    const rows = contactsOf(4);
    const before = rows.map((r) => ({ ...r }));
    orgOf(rows, { [String(rows[0]!.Id)]: ['Email'] });
    const snapshot = await maskAll();
    stdout = '';
    const json = join(store, 'attestation.json');
    const markdown = join(store, 'attestation.md');

    const code = await run('verify', '--org', 'ORG', '--backup', snapshot, '--out', json);
    await run('verify', '--org', 'ORG', '--backup', snapshot, '--out', markdown);

    expect(code).toBe(1);
    expect(stdout).toContain(`Email: 1 value(s) left of 4 compared — ${String(before[0]!.Id)}`);
    const jsonText = readFileSync(json, 'utf8');
    const markdownText = readFileSync(markdown, 'utf8');
    for (const value of before.flatMap((r) => Object.values(r)).filter((v) => v !== null)) {
      expect(jsonText).not.toContain(String(value));
      expect(markdownText).not.toContain(String(value));
    }
    expect(JSON.parse(jsonText)).toMatchObject({ verdict: 'left', totals: { valuesLeft: 1 } });
    // Each verification has its own id and time: the digest a Markdown quotes is its own JSON's.
    expect(markdownText).toMatch(/SHA-256 of the JSON attestation: `[0-9a-f]{64}`/);
    expect(createHash('sha256').update(jsonText).digest('hex')).toMatch(/^[0-9a-f]{64}$/);
  });

  it('names after its verdict the maskings of the org that wait, and ends as the verdict says', async () => {
    orgOf(contactsOf(2));
    const snapshot = await maskAll();
    new MaskingCheckpointStore(fileConfigStore(join(store, 'snapshots.json'))).save({
      id: 'run-stopped',
      orgId: 'ORG',
      templateId: 'tpl-gdpr-standard',
      fingerprint: 'a'.repeat(64),
      savedAt: '2026-01-05T09:00:00.000Z',
      objects: [{ objectApiName: 'Lead', done: true, refused: ['00Q000000000001AAA'] }],
      asked: askedOfMasking({ objects: ['Lead'], where: "LastName = 'A'" }, ['Lead']),
    });
    stdout = '';

    expect(await run('verify', '--org', 'ORG', '--backup', snapshot)).toBeUndefined();

    expect(stdout).toContain('No value left');
    const [verdict, rest] = stdout.split('A masking of ORG ended with something left');
    expect(verdict).toContain('No value left');
    expect(rest).toContain(
      'what it left keeps its values, whatever is found here, unless another masking has gone ' +
        'over it since:',
    );
    expect(rest).toContain('--abandon run-stopped');

    stdout = '';
    expect(await run('verify', '--org', 'ORG', '--backup', snapshot, '--json')).toBeUndefined();
    const said = JSON.parse(stdout) as { waiting: Array<{ id: string; objects: string[] }> };
    expect(said.waiting).toEqual([
      expect.objectContaining({ id: 'run-stopped', objects: ['Lead'], where: "LastName = '…'" }),
    ]);
  });

  it('says on the screen the masking another process still writes, as its JSON does', async () => {
    orgOf(contactsOf(2));
    const snapshot = await maskAll();
    openMasking(fileConfigStore(join(store, 'snapshots.json')), store, {
      orgId: 'ORG',
      organizationId: '00D000000000001AAA',
      objectApiName: 'Lead',
      field: 'Email',
      lastId: '00Q000000000001AAA',
      lastActivityAt: new Date().toISOString(),
    });
    mkdirSync(storageWrittenDirOf(), { recursive: true });
    const note = join(storageWrittenDirOf(), '00D000000000001.ndjson');
    writeFileSync(
      note,
      `${JSON.stringify({
        at: new Date().toISOString(),
        begunMB: 0,
        run: 'set-1',
        pid: process.ppid,
        host: hostname(),
        action: 'anonymize_execute',
        side: 'terminal',
      })}\n`,
    );
    try {
      stdout = '';
      expect(await run('verify', '--org', 'ORG', '--backup', snapshot)).toBeUndefined();

      expect(stdout).toContain('No value left');
      expect(stdout).toMatch(
        /A masking of ORG goes on in another process, and what it has not masked yet keeps its values, whatever is found here:\n {2}set set-1 goes on: Lead/,
      );
      expect(stdout).not.toContain('stopped before');
    } finally {
      rmSync(note, { force: true });
    }
  });

  it('refuses a backup no masking kept, and ends 1', async () => {
    orgOf(contactsOf(1));

    const code = await run('verify', '--org', 'ORG', '--backup', 'nothing-here');

    expect(code).toBe(1);
    expect(stderr).toContain('verify refused (BACKUP_NOT_FOUND)');
  });

  it('sends a backup VS Code keeps to the page that verifies it, and reads nothing of the org', async () => {
    orgOf(contactsOf(1));
    await keepPageSyncRun(store, {
      runId: 'run-1',
      sourceOrgId: '00D000000000001AAA',
      targetOrgId: '00D000000000002AAA',
      before: { Contact: [{ Id: '003000000000001AAA' }] },
    });

    const code = await run('verify', '--org', 'ORG', '--backup', 'sync-before-run-1');

    expect(code).toBe(1);
    expect(stderr).toContain('from the Backups tab of DataOps, in VS Code');
    expect(loadOrg).not.toHaveBeenCalled();
  });

  it('verifies a run at its end with --verify, and ends 1 when it left a value', async () => {
    const rows = contactsOf(3);
    orgOf(rows, { [String(rows[1]!.Id)]: ['LastName'] });

    await run(
      'anonymize',
      '--org',
      'ORG',
      '--object',
      'Contact',
      '--template',
      'tpl-gdpr-standard',
      '--yes',
      '--verify',
      '--json',
    );

    expect(process.exitCode).toBe(1);
    const said = JSON.parse(stdout) as { verification: MaskingVerification };
    expect(said.verification.verdict).toBe('left');
    expect(
      said.verification.objects[0]!.fields.find((f) => f.fieldApiName === 'LastName'),
    ).toMatchObject({ left: 1 });
  });

  it('ends 0 on a run --verify finds clean', async () => {
    orgOf(contactsOf(3));

    await maskAll('--verify');

    expect(process.exitCode).toBeUndefined();
    expect(stdout).toContain('No value left');
  });
});

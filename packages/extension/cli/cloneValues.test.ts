import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { Connection } from 'jsforce';
import type { ForgeRunVerification, MaskingVerification } from '@sandforge/shared';

vi.mock('../src/core/connection/sfRun.js', () => ({ askSf: vi.fn() }));
vi.mock('./sfSession.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./sfSession.js')>();
  return { ...actual, loadOrg: vi.fn(), makeConn: vi.fn() };
});
// The records' verification is tested on its own: here it finds them all.
vi.mock('../src/modules/forge/RunVerifier.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/modules/forge/RunVerifier.js')>();
  return {
    ...actual,
    verifiedOrg: (conn: { alias: string }) => ({ org: conn.alias }),
    RunVerifier: class {
      async verify(): Promise<ForgeRunVerification> {
        return {
          verdict: 'verified',
          verifiedAt: '2026-12-02T11:00:00.000Z',
          attempts: 2,
          objects: [],
        };
      }
    },
  };
});
// The values' verification runs as it is, unless a test answers for it.
vi.mock('../src/modules/forge/forgeMaskingVerify.js', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../src/modules/forge/forgeMaskingVerify.js')>();
  return { ...actual, verifyCloneMasking: vi.fn(actual.verifyCloneMasking) };
});

import { loadOrg, makeConn } from './sfSession.js';
import { verifyCloneMasking, type CloneOrg } from '../src/modules/forge/forgeMaskingVerify.js';
import { valuesOfSummary, verifyValuesAndSay } from './cloneValues.js';
import { main } from './sandforge-clone';

/** Thrown in place of `process.exit` so a test can read the code it was given. */
class ExitCalled extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${String(code)})`);
  }
}

const TARGET_ORG = '00D000000000002AAA';
const SOURCE_ID = '003000000000001SRC';
const COPY_ID = '003000000000001AAA';

/** The summary a run that anonymized printed with `--json`: one contact created. */
function runSummary(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    tool: 'sandforge-clone',
    version: 1,
    source: 'SRC',
    target: 'TGT',
    targetOrgId: TARGET_ORG,
    record: SOURCE_ID,
    dryRun: false,
    anonymize: true,
    anonymizationMode: 'everything',
    anonymizedFields: { Contact: ['Email', 'LastName'] },
    result: {
      remapTable: { [SOURCE_ID]: COPY_ID },
      existingSourceIds: [],
      updatedSourceIds: [],
      createdByObject: [{ objectApiName: 'Contact', sourceIds: [SOURCE_ID] }],
      writtenBetween: { first: '2026-12-01T10:00:00.000Z', last: '2026-12-01T10:00:05.000Z' },
      contactPoints: { neutralized: true, fields: [], values: 0 },
      anonymizedAsWritten: [{ objectApiName: 'Contact', fields: ['Email', 'LastName'] }],
    },
    elapsedMs: 9_000,
    finishedAt: '2026-12-01T10:00:06.000Z',
    ...overrides,
  };
}

/** A clone's values as their verification gives them. */
function valuesFound(change: Partial<MaskingVerification> = {}): MaskingVerification {
  return {
    verificationId: 'v-1',
    backupId: 'clone-summary.json',
    from: 'clone',
    org: { name: 'TGT', type: 'Sandbox' },
    source: { name: 'SRC' },
    anonymizationMode: 'everything',
    rules: [{ objectApiName: 'Contact', fieldApiName: 'Email' }],
    runId: 'clone-summary.json',
    objects: [
      {
        objectApiName: 'Contact',
        kept: 1,
        verified: 1,
        gone: 0,
        notRead: 0,
        fields: [
          {
            fieldApiName: 'Email',
            compared: 1,
            left: 1,
            asItsRuleWrites: 0,
            leftIds: [COPY_ID],
          },
        ],
        elsewhere: [],
        textFields: 4,
      },
    ],
    totals: {
      kept: 1,
      verified: 1,
      valuesLeft: 1,
      foundElsewhere: 0,
      gone: 0,
      notRead: 0,
      notKept: 0,
      historyLeft: 0,
      reachable: 0,
    },
    reads: { requests: 4, maxRequests: 1000, stoppedAtBound: false, durationMs: 800 },
    verdict: 'left',
    verifiedAt: '2026-12-02T11:00:00.000Z',
    history: null,
    ...change,
  };
}

describe('valuesOfSummary', () => {
  it('reads what the run anonymized, in which mode, and when it began', () => {
    const read = valuesOfSummary(runSummary(), '/runs/clone-summary.json');

    expect(read).toEqual({
      values: {
        runId: 'clone-summary.json',
        anonymized: { Contact: ['Email', 'LastName'] },
        mode: 'everything',
        contactPointsNeutralized: true,
        notNamed: { Contact: expect.any(Function) },
        startedAt: new Date('2026-12-01T09:59:57.000Z'),
      },
    });
  });

  it('reads that the run took up another, by its part of the journal', () => {
    const takenUp = (part: number) =>
      (valuesOfSummary(runSummary({ part }), 'clone-summary.json') as { values: object }).values;

    expect(takenUp(1)).toHaveProperty('takenUp', true);
    expect(takenUp(0)).not.toHaveProperty('takenUp');
  });

  it('reads that the run kept the same owners, by its report of whose the records are', () => {
    const under = (owners: unknown, namesInTexts?: unknown) =>
      (
        valuesOfSummary(
          runSummary({ result: { ...(runSummary().result as object), owners, namesInTexts } }),
          'clone-summary.json',
        ) as { values: object }
      ).values;

    expect(under({ choice: 'same', kept: 1 })).toHaveProperty('ownersKept', true);
    expect(under({ choice: 'me', kept: 0 })).not.toHaveProperty('ownersKept');
    // A run that sent no record with an owner says it of its texts alone.
    expect(under(undefined, { people: 0, companies: 0, ownersKept: true })).toHaveProperty(
      'ownersKept',
      true,
    );
    expect(under(undefined, { people: 3, companies: 0 })).not.toHaveProperty('ownersKept');
    // Said by no report, or one it cannot read: the users are looked for.
    expect(under(undefined)).not.toHaveProperty('ownersKept');
    expect(under('same')).not.toHaveProperty('ownersKept');
  });

  it('reads the fields --map renamed, and what the run anonymized as it wrote beside its graph', () => {
    // A parent read from outside the graph is anonymized by the detector as
    // the run writes it: only the run's result names those fields.
    const summary = runSummary({
      fieldMappings: { Contact: { Title: 'Job_Title__c' } },
    });
    (summary.result as Record<string, unknown>).anonymizedAsWritten = [
      { objectApiName: 'Contact', fields: ['Email', 'LastName'] },
      { objectApiName: 'Invoice__c', fields: ['Billing_Email__c'] },
    ];

    const read = valuesOfSummary(summary, 'clone-summary.json');

    expect(read).toMatchObject({
      values: {
        anonymized: { Contact: ['Email', 'LastName'], Invoice__c: ['Billing_Email__c'] },
        fieldMappings: { Contact: { Title: 'Job_Title__c' } },
      },
    });
    expect((read as { values: object }).values).not.toHaveProperty('asWrittenUnsaid');
  });

  it('reads the fields the target did not show as the run wrote, compared with the others', () => {
    const summary = runSummary({ anonymizedFields: { Contact: ['Birthdate', 'LastName'] } });
    (summary.result as Record<string, unknown>).anonymizedAsWritten = [
      { objectApiName: 'Contact', fields: ['LastName'], notInTarget: ['Birthdate'] },
      { objectApiName: 'Invoice__c', fields: [], notInTarget: ['Payer_SSN__c'] },
    ];

    expect(valuesOfSummary(summary, 'clone-summary.json')).toMatchObject({
      values: {
        anonymized: { Contact: ['Birthdate', 'LastName'], Invoice__c: ['Payer_SSN__c'] },
        notInTarget: { Contact: ['Birthdate'], Invoice__c: ['Payer_SSN__c'] },
      },
    });
  });

  it('reads the short texts the run read, an object it anonymized no field of among them', () => {
    const summary = runSummary({
      anonymizedFields: { Contact: [] },
      result: {
        ...(runSummary().result as object),
        anonymizedAsWritten: [],
        shortTexts: [{ objectApiName: 'Case', fields: ['Subject'] }],
      },
    });

    expect(valuesOfSummary(summary, 'clone-summary.json')).toMatchObject({
      values: { anonymized: { Contact: [] }, shortTexts: { Case: ['Subject'] } },
    });
  });

  it('reads the fields the run copied without anyone choosing it, under the names the run wrote them by', async () => {
    const said = (change: Record<string, unknown>): string[] => {
      const read = valuesOfSummary(runSummary(change), 'clone-summary.json') as {
        values: { notNamed?: Record<string, (described: unknown) => string[]> };
      };
      const fields = [
        { name: 'LastName', type: 'string' },
        { name: 'Email', type: 'email' },
        { name: 'MobilePhone', type: 'phone' },
      ];
      return read.values.notNamed?.Contact?.({ name: 'Contact', fields }) ?? [];
    };
    const personalFieldsCopied = { Contact: ['MobilePhone'] };

    expect(said({ personalFieldsCopied })).toEqual(['MobilePhone']);
    expect(said({ personalFieldsCopied, leftAsChosen: true })).toEqual([]);
    expect(said({ personalFieldsCopied, anonymizationMode: 'standard' })).toEqual([]);
    // Printed before a summary named what it copies: what the mode covers today says it.
    expect(said({})).toEqual(['MobilePhone']);
  });

  it('says a summary printed before the run named what it anonymized as it wrote', () => {
    const summary = runSummary();
    delete (summary.result as Record<string, unknown>).anonymizedAsWritten;

    expect(valuesOfSummary(summary, 'clone-summary.json')).toMatchObject({
      values: { anonymized: { Contact: ['Email', 'LastName'] }, asWrittenUnsaid: true },
    });
  });

  it.each([
    ['a summary that does not say whether it anonymized', { anonymize: undefined }, 'does not say'],
    ['a run that did not anonymize', { anonymize: false }, 'did not anonymize'],
    [
      'a summary that names no field it anonymized',
      { anonymizedFields: undefined },
      'anonymizedFields',
    ],
    [
      'a summary whose fields it cannot read, by what it could not read',
      { personalFieldsCopied: { Contact: 'Name' } },
      'cannot read: personalFieldsCopied.Contact: ',
    ],
    [
      'a run that anonymized no field',
      {
        anonymizedFields: { Contact: [] },
        result: { ...(runSummary().result as object), anonymizedAsWritten: [] },
      },
      'no field',
    ],
  ])('refuses %s, and says the records verify without --values', (_label, change, words) => {
    const read = valuesOfSummary(runSummary(change), 'clone-summary.json');

    expect(read).toHaveProperty('refusal');
    const { refusal } = read as { refusal: string };
    expect(refusal).toContain(words);
    expect(refusal).toContain('Its records can still be verified without --values.');
  });
});

describe('verifyValuesAndSay', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sandforge-clone-values-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  /** An org holding one contact, by Id. */
  function orgOf(row: Record<string, unknown>): CloneOrg {
    const query = async (soql: string): Promise<{ totalSize: number; records: unknown[] }> => {
      const columns = /^SELECT (.+) FROM/.exec(soql)![1]!.split(', ');
      return {
        totalSize: 1,
        records: [Object.fromEntries(columns.map((c) => [c, row[c] ?? null]))],
      };
    };
    return {
      describe: async () => ({
        fields: [
          { name: 'Id', type: 'id' },
          { name: 'LastName', type: 'string' },
          { name: 'Email', type: 'email' },
          { name: 'Description', type: 'textarea' },
        ],
      }),
      query,
      queryAll: query,
    };
  }

  it('says what it found and writes an attestation with no value and no record id', async () => {
    const lines: string[] = [];
    const out = join(dir, 'att.md');
    const found = await verifyValuesAndSay(
      {
        source: {
          org: orgOf({ Id: SOURCE_ID, LastName: 'Okafor', Email: 'p.okafor@corp-sample.example' }),
          name: 'SRC',
        },
        target: {
          org: orgOf({
            Id: COPY_ID,
            LastName: 'Hale',
            Email: 'robin.hale@example.invalid',
            Description: 'Wrote from p.okafor@corp-sample.example.',
          }),
          name: 'TGT',
          type: 'Sandbox',
        },
      },
      {
        runId: 'clone-summary.json',
        anonymized: { Contact: ['Email', 'LastName'] },
        mode: 'standard',
        contactPointsNeutralized: true,
        records: [{ objectApiName: 'Contact', ids: [COPY_ID] }],
        remapTable: { [SOURCE_ID]: COPY_ID },
      },
      { verificationId: 'v-1', maxRequests: 1000, out, say: (line) => lines.push(line) },
    );

    expect(found.code).toBe(1);
    expect(lines).toContain(
      `    found elsewhere: Description (email address) on 1 record(s) — ${COPY_ID}`,
    );
    expect(lines.at(-1)).toMatch(/^attestation: .*att\.md \(SHA-256 of its JSON: [0-9a-f]{64}\)$/);
    const attestation = readFileSync(out, 'utf8');
    expect(attestation).toContain('- Copied from: SRC');
    for (const never of ['p.okafor@corp-sample.example', 'Okafor', 'Hale', COPY_ID.slice(0, 15)]) {
      expect(attestation).not.toContain(never);
    }
  });
});

describe('the values of a clone into an org without a field it was to anonymize', () => {
  it('verify to no value left, exit 0, the field named as written to no copy', async () => {
    // An org without person accounts has no birthdate of an account: the
    // verification looked for it there, and never concluded.
    const fields = [
      { name: 'Id', type: 'id' },
      { name: 'Name', type: 'string' },
    ];
    const orgOf = (row: Record<string, unknown>, more: typeof fields = []): CloneOrg => {
      const query: CloneOrg['query'] = async (soql) => ({
        totalSize: 1,
        records: [
          Object.fromEntries(
            /^SELECT (.+) FROM/
              .exec(soql)![1]!
              .split(', ')
              .map((c) => [c, row[c] ?? null]),
          ),
        ],
      });
      return {
        describe: async () => ({ fields: [...fields, ...more] }),
        query,
        queryAll: query,
      };
    };
    const [source, copy] = ['001000000000001SRC', '001000000000001AAA'];
    const summary = runSummary({ anonymizedFields: { Account: ['Name', 'PersonBirthdate'] } });
    (summary.result as Record<string, unknown>).anonymizedAsWritten = [
      { objectApiName: 'Account', fields: ['Name'], notInTarget: ['PersonBirthdate'] },
    ];
    const read = valuesOfSummary(summary, 'clone-summary.json') as {
      values: Parameters<typeof verifyValuesAndSay>[1];
    };
    const lines: string[] = [];

    const found = await verifyValuesAndSay(
      {
        source: {
          org: orgOf({ Id: source, Name: 'Jeanne Martinez', PersonBirthdate: '1980-05-12' }, [
            { name: 'PersonBirthdate', type: 'date' },
          ]),
          name: 'SRC',
        },
        target: { org: orgOf({ Id: copy, Name: 'Avery Lane' }), name: 'TGT' },
      },
      {
        ...read.values,
        records: [{ objectApiName: 'Account', ids: [copy] }],
        remapTable: { [source]: copy },
      },
      { verificationId: 'v-1', maxRequests: 1000, say: (line) => lines.push(line) },
    );

    expect(found.verification.verdict).toBe('clean');
    expect(found.code).toBe(0);
    expect(lines).toContain(
      '    not shown by the target, so the run wrote none of them: PersonBirthdate',
    );
    expect(lines.join('\n')).not.toContain('not compared');
  });
});

describe('sandforge clone --verify --values', () => {
  let dir: string;
  let printed: string[];
  let stdout: string[];
  let stderr: string[];
  let unreachable: Set<string>;

  /** Run the command and return the exit code it stopped on. */
  async function run(args: string[]): Promise<number | undefined | Error> {
    try {
      await main(['node', 'sandforge-clone.ts', ...args]);
      return undefined;
    } catch (err: unknown) {
      if (err instanceof ExitCalled) return err.code;
      return err as Error;
    }
  }

  function file(content: unknown): string {
    const path = join(dir, 'clone-summary.json');
    writeFileSync(path, JSON.stringify(content), 'utf8');
    return path;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    dir = mkdtempSync(join(tmpdir(), 'sandforge-clone-values-'));
    printed = [];
    stdout = [];
    stderr = [];
    unreachable = new Set();
    vi.spyOn(process, 'exit').mockImplementation((code?: string | number | null) => {
      throw new ExitCalled(typeof code === 'number' ? code : undefined);
    });
    vi.spyOn(console, 'log').mockImplementation((line: unknown) => {
      printed.push(String(line));
    });
    vi.spyOn(console, 'error').mockImplementation((line: unknown) => {
      stderr.push(String(line));
    });
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      stdout.push(String(chunk));
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
      stderr.push(String(chunk));
      return true;
    });
    vi.mocked(loadOrg).mockImplementation(async (alias) => {
      if (unreachable.has(alias))
        throw new Error(`No authorization information found for ${alias}.`);
      return {
        alias,
        username: '',
        instanceUrl: `https://${alias.toLowerCase()}.example.com`,
        accessToken: 'token',
      };
    });
    vi.mocked(makeConn).mockImplementation(
      (org) =>
        ({
          alias: org.alias,
          query: vi.fn(async () => ({
            totalSize: 1,
            done: true,
            records: [{ Id: TARGET_ORG, IsSandbox: true }],
          })),
        }) as unknown as Connection,
    );
    vi.mocked(verifyCloneMasking).mockResolvedValue(valuesFound());
  });

  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  it('reads the copies against their source, says what it found, and exits 1 on a value left', async () => {
    const path = file(runSummary());
    const out = join(dir, 'att.json');

    expect(await run(['--verify', path, '--target', 'TGT', '--values', '--out', out])).toBe(1);

    const [orgs, clone, options] = vi.mocked(verifyCloneMasking).mock.calls[0]!;
    expect(orgs).toEqual({ source: { org: 'SRC' }, target: { org: 'TGT' } });
    expect(clone).toMatchObject({
      runId: 'clone-summary.json',
      records: [{ objectApiName: 'Contact', ids: [COPY_ID] }],
      remapTable: { [SOURCE_ID]: COPY_ID },
      anonymized: { Contact: ['Email', 'LastName'] },
      mode: 'everything',
      contactPointsNeutralized: true,
    });
    expect(options).toMatchObject({
      target: { name: 'TGT', type: 'Sandbox' },
      source: { name: 'SRC' },
      maxRequests: 1000,
    });
    expect(printed).toContain(`    Email: 1 value(s) left of 1 compared — ${COPY_ID}`);
    expect(JSON.parse(readFileSync(out, 'utf8'))).toMatchObject({
      verdict: 'left',
      backup: { id: 'clone-summary.json', from: 'clone' },
    });
  });

  it('exits as the records verify when the values are clean, and gives them under masking with --json', async () => {
    vi.mocked(verifyCloneMasking).mockResolvedValue(
      valuesFound({
        verdict: 'clean',
        totals: { ...valuesFound().totals, valuesLeft: 0 },
      }),
    );
    const path = file(runSummary());

    expect(
      await run([
        '--verify',
        path,
        '--target',
        'TGT',
        '--values',
        '--max-requests',
        '40',
        '--json',
      ]),
    ).toBeUndefined();

    expect(vi.mocked(verifyCloneMasking).mock.calls[0]![2]).toMatchObject({ maxRequests: 40 });
    const document = JSON.parse(stdout.join('')) as { masking: MaskingVerification };
    expect(document.masking).toMatchObject({ verdict: 'clean', from: 'clone' });
  });

  it('compares a field --map renamed under the name the run wrote it, as the panel does', async () => {
    // The command compared each anonymized field under its source name: one
    // the target does not have read as not compared, and one it has, which
    // the run never wrote, was attested in place of the field it wrote.
    const path = file(runSummary({ fieldMappings: { Contact: { LastName: 'Surname__c' } } }));

    expect(await run(['--verify', path, '--target', 'TGT', '--values'])).toBe(1);

    expect(vi.mocked(verifyCloneMasking).mock.calls[0]![1]).toMatchObject({
      anonymized: { Contact: ['Email', 'LastName'] },
      fieldMappings: { Contact: { LastName: 'Surname__c' } },
    });
  });

  it('counts apart, never compared, the copies of an object a summary printed before it said what it anonymized as it wrote names no field of', async () => {
    const summary = runSummary();
    const result = summary.result as Record<string, unknown>;
    delete result.anonymizedAsWritten;
    result.remapTable = { [SOURCE_ID]: COPY_ID, a01000000000002SRC: 'a01000000000002AAA' };
    result.createdByObject = [
      { objectApiName: 'Contact', sourceIds: [SOURCE_ID] },
      { objectApiName: 'Invoice__c', sourceIds: ['a01000000000002SRC'] },
    ];
    const path = file(summary);

    expect(await run(['--verify', path, '--target', 'TGT', '--values'])).toBe(1);

    const clone = vi.mocked(verifyCloneMasking).mock.calls[0]![1];
    expect(clone).toMatchObject({ fieldsNotRecorded: ['Invoice__c'] });
    expect(clone).not.toHaveProperty('asWrittenUnsaid');
  });

  it('names nothing apart of a summary that says what the run anonymized as it wrote', async () => {
    const path = file(runSummary());

    await run(['--verify', path, '--target', 'TGT', '--values']);

    expect(vi.mocked(verifyCloneMasking).mock.calls[0]![1]).not.toHaveProperty('fieldsNotRecorded');
  });

  it('exits 1 when a copy’s source changed since the run, though no value was found left', async () => {
    // What the source holds now is all a copy is set against: a value it
    // held when the run copied it, changed since, would not be found.
    vi.mocked(verifyCloneMasking).mockResolvedValue(
      valuesFound({
        objects: [
          {
            ...valuesFound().objects[0]!,
            fields: [{ fieldApiName: 'Email', compared: 1, left: 0, asItsRuleWrites: 0 }],
            changedInSource: 1,
          },
        ],
        totals: { ...valuesFound().totals, valuesLeft: 0, changedInSource: 1 },
        verdict: 'incomplete',
      }),
    );
    const path = file(runSummary());

    expect(await run(['--verify', path, '--target', 'TGT', '--values'])).toBe(1);

    expect(printed.join('\n')).toContain('1 changed in the source since the run');
    expect(printed.join('\n')).toContain(
      'Incomplete: no value was found left, but copies were not read, their source record is ' +
        'gone or changed since the run',
    );
  });

  it('refuses --values of a run that did not anonymize before it contacts an org, exit 2', async () => {
    const path = file(runSummary({ anonymize: false }));

    expect(await run(['--verify', path, '--target', 'TGT', '--values'])).toBe(2);

    expect(stderr.join('')).toContain(`--values: ${path} is of a run that did not anonymize`);
    expect(loadOrg).not.toHaveBeenCalled();
  });

  it('refuses --out and --max-requests without --values, exit 2', async () => {
    const path = file(runSummary());

    expect(await run(['--verify', path, '--target', 'TGT', '--out', 'att.md'])).toBe(2);
    expect(stderr.join('')).toContain('--out go with --values');
    expect(loadOrg).not.toHaveBeenCalled();
  });

  it('exits 1 with no value compared when the org the run read from cannot be reached', async () => {
    unreachable.add('SRC');
    const path = file(runSummary());

    expect(await run(['--verify', path, '--target', 'TGT', '--values'])).toBe(1);

    expect(verifyCloneMasking).not.toHaveBeenCalled();
    expect(stderr.join('')).toContain("--values reads each copy's source record, and the org");
    expect(stderr.join('')).toContain('no value was compared');
  });

  it('says on one line why that org cannot be reached, none a command to a CI job', async () => {
    const known = vi.mocked(loadOrg).getMockImplementation()!;
    vi.mocked(loadOrg).mockImplementation(async (alias) => {
      if (alias === 'SRC') throw new Error('expired access/refresh token\n::error::from the org');
      return known(alias);
    });

    expect(await run(['--verify', file(runSummary()), '--target', 'TGT', '--values'])).toBe(1);

    expect(stderr.join('')).toContain(
      'SRC, could not be reached: expired access/refresh token ::error::from the org: no value ' +
        'was compared.\n',
    );
  });
});

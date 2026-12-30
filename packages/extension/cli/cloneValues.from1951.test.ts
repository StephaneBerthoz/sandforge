import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
    verifiedOrg: (conn: unknown) => conn,
    RunVerifier: class {
      async verify(): Promise<ForgeRunVerification> {
        const verifiedAt = '2026-12-31T08:00:00.000Z';
        return { verdict: 'verified', verifiedAt, attempts: 1, objects: [] };
      }
    },
  };
});

import { realDescribe } from '../src/test/realDescribes.js';
import { writtenBy1951 } from '../src/test/writtenBy.js';
import { main } from './sandforge-clone';
import { loadOrg, makeConn } from './sfSession.js';

/*
 * `--verify --values` of the summary 1.95.1 itself printed of a clone asked to
 * anonymize everything and held to the fields of its template: it names the
 * account's name, its addresses and its texts among the fields it copied, and
 * the verification that read what it anonymized alone found no value left.
 * The orgs are in memory, their objects as a real org describes them.
 */

/** Thrown in place of `process.exit` so a test can read the code it was given. */
class ExitCalled extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${String(code)})`);
  }
}

interface Summary {
  targetOrgId: string;
  record: string;
  anonymizedFields: Record<string, string[]>;
  personalFieldsCopied: Record<string, string[]>;
  result: {
    remapTable: Record<string, string>;
    createdByObject: Array<{ objectApiName: string; sourceIds: string[] }>;
  };
}

/** The summary, as 1.95.1 printed it. */
const PRINTED = JSON.parse(readFileSync(writtenBy1951('cloneOfEverything'), 'utf8')) as Summary;
const created = Object.fromEntries(
  PRINTED.result.createdByObject.map((one) => [one.objectApiName, one.sourceIds]),
);
const [ACCOUNT = ''] = created.Account ?? [];
const [FIRST = '', SECOND = ''] = created.Contact ?? [];

type Row = Record<string, unknown>;

/** What the source holds: the account, and the two contacts of it. */
const SOURCE: Record<string, Row> = {
  [ACCOUNT]: {
    Name: 'Fauvette-Delorme',
    Phone: '+33 1 40 00 00 00',
    BillingCity: 'Annecy',
    Website: 'https://fauvette-delorme.example',
    Site: 'Workshop',
  },
  [FIRST]: {
    FirstName: 'Clementine',
    LastName: 'Hautbourg',
    Email: 'c.hautbourg@fauvette-delorme.example',
    Title: 'Buyer',
  },
  [SECOND]: { FirstName: 'Anatole', LastName: 'Verchere', Department: 'Stores' },
};

/** What 1.95.1 wrote: the fields of the template anonymized, every other as the source holds it. */
const COPIED: Record<string, Row> = {
  [ACCOUNT]: { ...SOURCE[ACCOUNT], Phone: '+33 1 99 00 12 34' },
  [FIRST]: {
    ...SOURCE[FIRST],
    FirstName: 'Robin',
    LastName: 'Hale',
    Email: 'robin.hale.1@example.invalid',
  },
  [SECOND]: { ...SOURCE[SECOND], FirstName: 'Avery', LastName: 'Lane' },
};

/** The person accounts' field of a contact's own, which 1.95.1 did not recognize. */
const PERSON_FIELD = { name: 'SSN__pc', type: 'string', createable: true, updateable: true };

/** An org of these rows, its objects described as a real org describes them, person accounts on. */
function orgOf(alias: string, rows: Record<string, Row>): Connection {
  const query = async (
    soql: string,
  ): Promise<{ totalSize: number; done: true; records: Row[] }> => {
    if (/FROM Organization/i.test(soql)) {
      const records = [{ Id: PRINTED.targetOrgId, IsSandbox: true }];
      return { totalSize: 1, done: true, records };
    }
    const columns = (/^SELECT (.+?) FROM/i.exec(soql)?.[1] ?? '').split(', ');
    const records = Object.entries(rows)
      .filter(([id]) => soql.includes(id.slice(0, 15)))
      .map(([Id, row]) =>
        Object.fromEntries(columns.map((c) => [c, c === 'Id' ? Id : (row[c] ?? null)])),
      );
    return { totalSize: records.length, done: true, records };
  };
  return {
    alias,
    query,
    queryAll: query,
    describe: async (name: string) => ({
      name,
      fields: [
        ...Object.entries(realDescribe(name)?.fields ?? {}).map(([field, [type, ...flags]]) => ({
          name: field,
          type,
          createable: flags.includes('create'),
          updateable: flags.includes('update'),
          nillable: true,
        })),
        ...(name === 'Account' ? [{ ...PERSON_FIELD, nillable: true }] : []),
      ],
    }),
  } as unknown as Connection;
}

let dir: string;
let stdout: string;
let said: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sandforge-values-1951-'));
  stdout = '';
  said = '';
  vi.spyOn(process, 'exit').mockImplementation((code?: string | number | null) => {
    throw new ExitCalled(typeof code === 'number' ? code : undefined);
  });
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
    stdout += String(chunk);
    return true;
  });
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
    said += String(chunk);
    return true;
  });
  vi.spyOn(console, 'log').mockImplementation((line: unknown) => {
    said += `${String(line)}\n`;
  });
  vi.spyOn(console, 'error').mockImplementation((line: unknown) => {
    said += `${String(line)}\n`;
  });
  vi.mocked(loadOrg).mockImplementation(async (alias) => ({
    alias,
    username: '',
    instanceUrl: `https://${alias.toLowerCase()}.example.com`,
    accessToken: 'token',
  }));
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

/** `--verify --values --json` of the summary, `change` made to it, over the copies given. */
async function verified(
  copies: Record<string, Row>,
  change: (summary: Summary & Record<string, unknown>) => void = () => undefined,
  source: Record<string, Row> = SOURCE,
): Promise<{ code: number | undefined; masking: MaskingVerification }> {
  const summary = structuredClone(PRINTED) as Summary & Record<string, unknown>;
  change(summary);
  const path = join(dir, 'c2.json');
  writeFileSync(path, JSON.stringify(summary), 'utf8');
  const target = Object.fromEntries(
    Object.entries(copies).map(([id, row]) => [PRINTED.result.remapTable[id] ?? id, row]),
  );
  vi.mocked(makeConn).mockImplementation(({ alias }) =>
    alias === 'SRC' ? orgOf(alias, source) : orgOf(alias, target),
  );
  let code: number | undefined;
  try {
    const line = ['--verify', path, '--target', 'TGT', '--values', '--json'];
    await main(['node', 'sandforge-clone.ts', ...line]);
  } catch (err: unknown) {
    if (!(err instanceof ExitCalled)) throw err;
    code = err.code;
  }
  return { code, ...(JSON.parse(stdout) as { masking: MaskingVerification }) };
}

/** What the verification says of an object. */
const of = (masking: MaskingVerification, object: string) =>
  masking.objects.find((one) => one.objectApiName === object);

describe('clone --verify --values of a clone 1.95.1 asked to anonymize everything', () => {
  it('finds left, and names apart, the fields its summary says it copied, exit 1', async () => {
    const { code, masking } = await verified(COPIED);

    expect(masking.verdict).toBe('left');
    expect(code).toBe(1);
    expect(new Set(of(masking, 'Account')?.fieldsNotAnonymized)).toEqual(
      new Set(['Name', 'BillingCity', 'Website']),
    );
    expect(of(masking, 'Account')?.fields).toContainEqual(
      expect.objectContaining({ fieldApiName: 'Name', compared: 1, left: 1 }),
    );
    // What the template listed was anonymized, and no copied field of a contact holds a value.
    expect(of(masking, 'Contact')).not.toHaveProperty('fieldsNotAnonymized');
    expect(said).toContain(
      '    not anonymized: this run was to anonymize these fields and copied them as the source ' +
        'holds them: BillingCity, Name, Website. Unless you had left them yourself, delete what ' +
        'it created with --remove and clone again',
    );
  });

  it('finds no value left once every one of these fields was masked, exit 0', async () => {
    const { code, masking } = await verified({
      ...COPIED,
      [ACCOUNT]: {
        Name: 'Account 1',
        Phone: '+33 1 99 00 12 34',
        BillingCity: 'Lakeview',
        Site: 'Workshop',
      },
    });

    expect(masking.verdict).toBe('clean');
    expect(code).toBeUndefined();
  });

  it('compares no field someone chose to copy, which a summary says from 1.96.0 on', async () => {
    const { code, masking } = await verified(COPIED, (summary) => {
      summary.leftAsChosen = true;
    });

    expect(masking.verdict).toBe('clean');
    expect(code).toBeUndefined();
  });

  describe('in the mode standard', () => {
    const standard = (summary: Summary & Record<string, unknown>): void => {
      summary.anonymizationMode = 'standard';
    };

    it('compares none of the fields its summary says that mode copies', async () => {
      const { code, masking } = await verified(COPIED, standard);

      expect(masking.verdict).toBe('clean');
      expect(code).toBeUndefined();
    });

    it('finds left a personal field this version recognizes and that one did not, exit 1', async () => {
      const held = { SSN__pc: '078-05-1120' };
      const { code, masking } = await verified(
        { ...COPIED, [ACCOUNT]: { ...COPIED[ACCOUNT], ...held } },
        standard,
        { ...SOURCE, [ACCOUNT]: { ...SOURCE[ACCOUNT], ...held } },
      );

      expect(masking.verdict).toBe('left');
      expect(code).toBe(1);
      expect(of(masking, 'Account')?.fieldsNotAnonymized).toEqual(['SSN__pc']);
    });
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./sfSession.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./sfSession.js')>();
  return { ...actual, loadOrg: vi.fn(actual.loadOrg), makeConn: vi.fn(actual.makeConn) };
});
// What the target runs: nothing.
vi.mock('./sandforge-clone.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./sandforge-clone.js')>()),
  targetAutomationReader: () => ({
    read: async () => ({
      objectsRead: [],
      objects: [],
      unread: [],
      conditionsNotRead: 0,
      conditionsBound: 25,
      requests: 0,
    }),
  }),
}));

import type { AutopilotOneLineTexts, ForgeFieldsAnonymized, NamesInTexts } from '@sandforge/shared';
import { countingConnection, largeOrg } from '../src/test/largeOrg';
import { loadOrg, makeConn } from './sfSession.js';
import { main, oneLineTextsLines } from './sandforge-autopilot';

/** The command line, after the script's own two words. */
const argv = (...rest: string[]) => [
  'node',
  'sandforge-autopilot.ts',
  '--source',
  'SRC',
  '--target',
  'TGT',
  '--object',
  'Case',
  '--object',
  'Contact',
  ...rest,
];

/** The subject of the first case: the first contact, and the account of the case. */
const SUBJECT = 'Call back First1 Last1';

/**
 * A source and a target over the same org of forty contacts and four cases,
 * the first case's subject naming the first contact. The source says how many
 * requests it was sent, and `hides` the fields its user may not see. The target
 * holds the subject of a case unique when told.
 */
function orgs(hides: Record<string, string[]> = {}, uniqueSubject = false) {
  const org = largeOrg({ customObjects: 0 });
  const held = org.objects.get('Case')?.fields.find((field) => field.name === 'Subject');
  if (held && uniqueSubject) Object.assign(held, { unique: true });
  const [first] = org.rows.Case;
  if (first) first.Subject = SUBJECT;
  const shown = largeOrg({ customObjects: 0 });
  shown.rows = org.rows;
  for (const [name, fields] of Object.entries(hides)) {
    const object = shown.objects.get(name);
    if (object) object.fields = object.fields.filter((field) => !fields.includes(field.name));
  }
  const source = countingConnection(shown);
  const target = countingConnection(org);
  const written: Record<string, Array<Record<string, unknown>>> = {};
  const limits = async () => ({
    DataStorageMB: { Max: 200, Remaining: 150 },
    DailyApiRequests: { Max: 15_000, Remaining: 14_000 },
    SingleEmail: { Max: 15, Remaining: 15 },
  });
  const targetConn = {
    ...target.conn,
    query: async (soql: string) =>
      soql.includes('FROM Organization')
        ? {
            records: [{ Id: '00D000000000001AAA', IsSandbox: true }],
            totalSize: 1,
            done: true as const,
          }
        : target.conn.query(soql),
    request: limits,
    sobject: (name: string) => ({
      ...target.conn.sobject(name),
      create: async (records: Array<Record<string, unknown>>) => {
        const held = (written[name] ??= []);
        return records.map((record) => {
          held.push(record);
          return { id: `${name}-${held.length}`, success: true, errors: [] };
        });
      },
      update: async (records: Array<{ Id?: string }>) =>
        records.map(({ Id }) => ({ id: Id, success: true, errors: [] })),
    }),
  };
  vi.mocked(loadOrg).mockImplementation(async (alias) => ({
    alias,
    username: `${alias}@example.invalid`,
    accessToken: 'token',
    instanceUrl: 'https://example.invalid',
  }));
  vi.mocked(makeConn).mockImplementation(
    (session) =>
      (session.alias === 'SRC' ? { ...source.conn, request: limits } : targetConn) as never,
  );
  return { written };
}

describe('sandforge-autopilot — the one-line texts of a run that anonymizes everything', () => {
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
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.exitCode = undefined;
  });

  /** What `--json` printed. */
  const printed = <T>(): T => JSON.parse(out.join('')) as T;

  it('gives a subject the name written on the contact it says, and says what it read', async () => {
    const { written } = orgs();

    await main(argv('--anonymize-everything'));

    const contact = written['Contact']?.[0] ?? {};
    expect(contact['LastName']).not.toBe('Last1');
    expect(written['Case']?.[0]?.['Subject']).toBe(
      `Call back ${String(contact['FirstName'])} ${String(contact['LastName'])}`,
    );
    const said = out.join('');
    expect(said).toContain('status:  success');
    expect(said).toContain('short texts read: 1 of 1 object(s): Case 1 (');
    expect(said).toMatch(
      /texts read for the names of the run: 40 people by first and last name, 20 company name\(s\) on the records tied to them, read in \d+ request\(s\) to the source/,
    );
    // Counts and field names alone: neither the subject nor the name in it.
    expect(said).not.toMatch(/Last1\b/);
  });

  it('names a key it writes as read that holds the name of a contact, and its records', async () => {
    const { written } = orgs({}, true);

    await main(argv('--anonymize-everything'));

    expect(written['Case']?.[0]?.['Subject']).toBe(SUBJECT);
    const said = out.join('');
    expect(said).toContain(
      'written as read though personal data was found in it: Case.Subject (1 record(s)): an External ID',
    );
    // A clone alone leaves a field out.
    expect(said).not.toContain('--exclude');
    expect(said).not.toMatch(/Last1\b/);
  });

  it('says with --dry-run which texts it would read and whose names first, those reads counted, and writes nothing', async () => {
    const { written } = orgs();

    await main(argv('--dry-run', '--json', '--compliance', 'gdpr'));
    const other = printed<Record<string, unknown>>();
    out.length = 0;
    err.length = 0;
    await main(argv('--dry-run', '--json', '--anonymize-everything'));

    interface Planned {
      oneLineTexts?: AutopilotOneLineTexts;
      writeGate: { sourceApiRequests: { estimate: number } };
    }
    const plan = printed<Planned>();
    expect(written).toEqual({});
    expect(other).not.toHaveProperty('oneLineTexts');
    expect(plan.oneLineTexts).toEqual({
      shortTexts: [{ objectApiName: 'Case', fields: ['Subject'] }],
      namesFrom: expect.arrayContaining([
        { objectApiName: 'Account', records: 20 },
        { objectApiName: 'Contact', records: 40 },
      ]),
      requests: 17,
    });
    expect(plan.writeGate.sourceApiRequests.estimate).toBe(
      (other as unknown as Planned).writeGate.sourceApiRequests.estimate + 17,
    );
    expect(err.join('')).toContain('names it would read them for: ');
  });

  it('says of a first name its user may not see that names could not be read, and ends partial', async () => {
    const { written } = orgs({ Contact: ['FirstName'] });

    await main(argv('--anonymize-everything', '--json'));

    const { result } = printed<{
      result: { status: string; shortTexts?: ForgeFieldsAnonymized[]; namesInTexts?: NamesInTexts };
    }>();
    expect(written['Case']?.[0]?.['Subject']).toBe(SUBJECT);
    expect(result.status).toBe('partial');
    expect(result.namesInTexts?.unread).toEqual([
      { objectApiName: 'Contact', code: 'INVALID_FIELD' },
    ]);
  });
});

describe('oneLineTextsLines', () => {
  const planned: AutopilotOneLineTexts = {
    shortTexts: [{ objectApiName: 'Case', fields: ['Subject'] }],
    namesFrom: [
      { objectApiName: 'Contact', records: 4_000 },
      { objectApiName: 'Account', records: 20 },
    ],
    requests: 3,
  };

  it('says whose names the run reads before its first write, and in how many requests', () => {
    const said = oneLineTextsLines(planned).join('\n');
    expect(said).toContain('the people its records point at, read before the first write from');
    expect(said).toContain(
      'Contact 4000, Account 20 record(s), in 3 request(s) to the source at most besides those ' +
        'of the records',
    );
  });

  it('says about how many, and why no maximum, where the source did not count whom a relation ties', () => {
    const said = oneLineTextsLines({ ...planned, tiedNotCounted: true }).join('\n');
    expect(said).toContain('in about 3 request(s) to the source besides those of the records');
    expect(said).not.toContain('at most');
    expect(said).toContain(
      'the source did not count how many people a relation ties to these records, the contacts ' +
        'of an account or the members of a campaign: past 2,000 of them, it takes more',
    );
  });

  it('says that the plan copies more people or companies than a run keeps the names of', () => {
    const lines = (past: AutopilotOneLineTexts['past']): string =>
      oneLineTextsLines({ ...planned, past }).join('\n');

    expect(lines({ most: 200_000, people: true })).toContain(
      'more people than the 200000 a run keeps the names of: a text may still name one of the others',
    );
    expect(lines({ most: 200_000, people: true, companies: true })).toContain(
      'more people and companies than the 200000',
    );
    expect(lines(undefined)).not.toContain('a run keeps the names of');
  });

  it('says the names it could not read, and never that there are none', () => {
    const lines = oneLineTextsLines({
      ...planned,
      unread: [{ objectApiName: 'Contact', code: 'INVALID_FIELD' }],
    }).join('\n');

    expect(lines).toContain('names it could not read: Contact (INVALID_FIELD)');
    expect(lines).toContain('the run would end partial');
  });

  it('says nothing of a plan that reads no text and no name', () => {
    expect(oneLineTextsLines({ shortTexts: [], namesFrom: [], requests: 0 })).toEqual([]);
  });
});

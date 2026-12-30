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

import type { ExecutionPlan } from '@sandforge/shared';
import { countingConnection, largeOrg } from '../src/test/largeOrg';
import { loadOrg, makeConn } from './sfSession.js';
import { main } from './sandforge-autopilot';

/** The command line, after the script's own two words. */
const argv = (...rest: string[]) => [
  'node',
  'sandforge-autopilot.ts',
  '--source',
  'SRC',
  '--target',
  'TGT',
  '--object',
  'Contact',
  ...rest,
];

/**
 * A source and a target over one org, whose contacts declare a disability and
 * refuse emails and a survey. Its admin classified no field, unless the org
 * answers `classificationRefused` when asked.
 */
function orgs(over: { classificationRefused?: string } = {}) {
  const org = largeOrg({ customObjects: 0 });
  const contact = org.objects.get('Contact');
  const like = contact?.fields.find((field) => field.name === 'LastName');
  if (!contact || !like) throw new Error('the org has its contacts');
  for (const [name, label] of [
    ['Disability__c', 'Declared disability'],
    ['HasOptedOutOfEmail', 'Email Opt Out'],
    ['Religion_Opt_Out__c', 'Religion survey opt-out'],
  ] as const) {
    contact.fields.push({ ...like, name, label, type: 'boolean', nillable: false });
  }
  // Read by a user without View Encrypted Data, it answers its mask.
  contact.fields.push({ ...like, name: 'Badge__c', label: 'Badge', type: 'encryptedstring' });
  for (const row of org.rows.Contact) {
    row.Badge__c = '***-1234';
    row.Disability__c = true;
    row.HasOptedOutOfEmail = true;
    row.Religion_Opt_Out__c = true;
  }
  const { conn } = countingConnection(org);
  const source = {
    conn: {
      ...conn,
      query: async (soql: string) =>
        soql.includes('FROM UserPermissionAccess')
          ? {
              records: [{ PermissionsViewEncryptedData: false }],
              totalSize: 1,
              done: true as const,
            }
          : conn.query(soql),
      tooling: {
        ...conn.tooling,
        query: async (soql: string) => {
          if (over.classificationRefused !== undefined) throw new Error(over.classificationRefused);
          return conn.tooling.query(soql);
        },
      },
    },
  };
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

describe('sandforge-autopilot — what a run anonymizes', () => {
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
    vi.unstubAllEnvs();
    process.exitCode = undefined;
  });

  describe('a checkbox that says something of a person', () => {
    it('is unticked in a run that anonymizes everything, an opt-out kept and named', async () => {
      const { written } = orgs();

      await main(argv('--anonymize-everything'));

      const contacts = written['Contact'] ?? [];
      expect(contacts).toHaveLength(40);
      expect(new Set(contacts.map((row) => row['Disability__c']))).toEqual(new Set([false]));
      expect(new Set(contacts.map((row) => row['HasOptedOutOfEmail']))).toEqual(new Set([true]));
      expect(new Set(contacts.map((row) => row['Religion_Opt_Out__c']))).toEqual(new Set([true]));
      const said = [...out, ...err].join('');
      expect(said).not.toContain('checkbox(es) that say something of a person');
      expect(said).toContain(
        '  checkbox(es) that say what a person chose (an opt-out, a refusal or a consent), copied as the source holds them under every framework: ' +
          'Contact.Religion_Opt_Out__c\n',
      );
    });

    it('is copied under another framework, and the plan names it', async () => {
      const { written } = orgs();

      await main(argv('--compliance', 'gdpr', '--dry-run', '--json'));

      const { plan } = JSON.parse(out.join('')) as { plan: ExecutionPlan };
      expect(plan.anonymizationSummary.copiedCheckboxes).toEqual([
        { objectApiName: 'Contact', fieldApiName: 'Disability__c' },
        { objectApiName: 'Contact', fieldApiName: 'Religion_Opt_Out__c', optOut: true },
      ]);
      expect(err.join('')).toContain(
        '  checkbox(es) that say something of a person, copied as the source holds them: ' +
          'Contact.Disability__c (--anonymize-everything unticks them)\n',
      );

      await main(argv('--compliance', 'gdpr'));
      expect(new Set(written['Contact']?.map((row) => row['Disability__c']))).toEqual(
        new Set([true]),
      );
    });

    it('is not spoken of by a plan that anonymizes nothing', async () => {
      orgs();

      await main(argv('--compliance', 'none', '--dry-run', '--json'));

      const { plan } = JSON.parse(out.join('')) as { plan: ExecutionPlan };
      expect(plan.anonymizationSummary).not.toHaveProperty('copiedCheckboxes');
    });
  });

  describe('objects whose classification the source refuses to give', () => {
    const REFUSED = "INVALID_TYPE: sObject type 'FieldDefinition' is not supported.";

    it('is refused before its first write, its dry run too, with the access to give and the way through', async () => {
      const { written } = orgs({ classificationRefused: REFUSED });

      await main(argv('--compliance', 'gdpr', '--dry-run', '--json'));
      const dry = JSON.parse(out.join('')) as {
        wouldBeRefused: string[];
        wouldBeRefusedCodes: string[];
      };
      expect(dry.wouldBeRefusedCodes).toEqual(['CLASSIFICATION_UNREAD']);
      // The accounts its contacts point at, which it writes too.
      expect(dry.wouldBeRefused[0]).toContain(`the fields of Contact, Account (${REFUSED})`);
      expect(dry.wouldBeRefused[0]).toContain('the permission View Setup and Configuration');
      expect(dry.wouldBeRefused[0]).toContain('--accept-unread-classification Contact,Account.');
      expect(process.exitCode).toBe(1);

      out = [];
      await expect(main(argv('--compliance', 'gdpr', '--json'))).rejects.toThrow(
        'CLASSIFICATION_UNREAD',
      );
      expect(JSON.parse(out.join(''))).toMatchObject({
        refused: {
          code: 'CLASSIFICATION_UNREAD',
          message: `${dry.wouldBeRefused[0]} Nothing was written.`,
        },
      });
      expect(written).toEqual({});
    });

    it('goes through once accepted by name, and says what goes as read', async () => {
      const { written } = orgs({ classificationRefused: REFUSED });

      await main(argv('--compliance', 'gdpr', '--accept-unread-classification', 'account,Contact'));

      expect(written['Contact']).toHaveLength(40);
      expect([...out, ...err].join('')).toContain(
        `classification not read for Contact, Account (${REFUSED}): a field the source org alone ` +
          'classifies as personal in Setup is written as the source holds it.',
      );
    });

    it('is not asked of a run that anonymizes nothing', async () => {
      const { written } = orgs({ classificationRefused: REFUSED });

      await main(argv('--compliance', 'none'));

      expect(written['Contact']).toHaveLength(40);
    });
  });

  it('says the emails and phones a framework replaced in a run told to keep them', async () => {
    const { written } = orgs();

    await main(argv('--compliance', 'gdpr', '--keep-contact-points'));

    const emails = (written['Contact'] ?? []).map((row) => String(row['Email']));
    expect(emails).toHaveLength(40);
    expect(emails.filter((email) => !email.endsWith('@example.com'))).toEqual([]);
    const said = [...out, ...err].join('');
    expect(said).toMatch(
      /emails and phone numbers: replaced by the framework in Contact\.Email[^;]*; those of any other field written as read/,
    );

    out = [];
    err = [];
    await main(argv('--compliance', 'none', '--keep-contact-points'));
    expect([...out, ...err].join('')).toContain(
      'emails and phone numbers: written as read (--keep-contact-points)\n',
    );
  });

  it('leaves out the encrypted fields its user reads masked, and names them', async () => {
    const { written } = orgs();

    await main(argv('--compliance', 'none'));

    expect(written['Contact']).toHaveLength(40);
    expect(written['Contact']?.filter((row) => 'Badge__c' in row)).toEqual([]);
    expect([...out, ...err].join('')).toMatch(
      /left out, encrypted, never copied as masks: [^\n]*View Encrypted Data[^\n]*\n {2}Contact {2}Badge__c\n/,
    );

    out = [];
    await main(argv('--compliance', 'none', '--json'));
    expect(JSON.parse(out.join(''))).toMatchObject({
      result: { encryptedFieldsLeftOut: [{ objectApiName: 'Contact', fields: ['Badge__c'] }] },
    });
  });

  describe('and in --json', () => {
    /** What the summary says of the emails and phone numbers of a run of `line`. */
    async function contactPointsOf(...line: string[]): Promise<unknown> {
      orgs();
      out = [];
      await main(argv(...line, '--json'));
      return (JSON.parse(out.join('')) as { result: { contactPoints?: unknown } }).result
        .contactPoints;
    }

    it('says a run told to keep them wrote them as read, and names those the framework replaced', async () => {
      // The summary on a terminal and the panel said it; the JSON said nothing.
      expect(await contactPointsOf('--compliance', 'none', '--keep-contact-points')).toEqual({
        neutralized: false,
        fields: [],
        values: 0,
      });

      expect(await contactPointsOf('--compliance', 'gdpr', '--keep-contact-points')).toMatchObject({
        neutralized: false,
        replacedByFramework: expect.arrayContaining([
          { objectApiName: 'Contact', field: 'Email' },
          { objectApiName: 'Contact', field: 'Phone' },
        ]),
      });
    });

    it('says what a run neutralized, field by field, as before', async () => {
      expect(await contactPointsOf('--compliance', 'none')).toMatchObject({
        neutralized: true,
        // The source's addresses are under .invalid already.
        fields: [{ objectApiName: 'Contact', field: 'Phone', kind: 'phone', values: 40 }],
      });
    });
  });

  describe('a line that names a framework where the environment asks for everything', () => {
    const FIRST = 'SANDFORGE_ANONYMIZATION=everything is set, and --compliance';

    it('goes first, and says that none anonymizes nothing beyond the emails and phones it neutralizes', async () => {
      const { written } = orgs();
      vi.stubEnv('SANDFORGE_ANONYMIZATION', 'everything');

      await main(argv('--compliance', 'none', '--json'));

      expect(JSON.parse(out.join(''))).toMatchObject({ anonymizationMode: 'standard' });
      expect(err.join('')).toContain(
        `${FIRST} none on the line goes first: nothing is anonymized beyond the emails and phone ` +
          'numbers the run neutralizes: names, addresses and the other personal fields go as the ' +
          'source holds them. Leave --compliance out, or give --anonymize-everything, to anonymize ' +
          'the personal fields SandForge recognizes.\n',
      );
      // As the run does: no address of the source is written.
      const emails = (written['Contact'] ?? []).map((row) => String(row['Email']));
      expect(emails).toHaveLength(40);
      expect(emails.filter((email) => !email.endsWith('.invalid'))).toEqual([]);
      expect(new Set(written['Contact']?.map((row) => row['Disability__c']))).toEqual(
        new Set([true]),
      );
    });

    it('says that nothing at all is anonymized when none keeps the emails and phones too', async () => {
      orgs();
      vi.stubEnv('SANDFORGE_ANONYMIZATION', 'everything');

      await main(argv('--compliance', 'none', '--keep-contact-points', '--dry-run', '--json'));

      expect(err.join('')).toContain(
        `${FIRST} none on the line goes first: nothing is anonymized: names, addresses, emails, ` +
          'phone numbers and the other personal fields go as the source holds them. Leave',
      );
    });

    it('goes first, and says that a framework anonymizes what its rules cover', async () => {
      orgs();
      vi.stubEnv('SANDFORGE_ANONYMIZATION', ' Everything ');

      await main(argv('--compliance', 'hipaa', '--dry-run', '--json'));

      const { plan } = JSON.parse(out.join('')) as { plan: ExecutionPlan };
      expect(plan.complianceFramework).toBe('hipaa');
      expect(err.join('')).toContain(
        `${FIRST} hipaa on the line goes first: only the personal fields its rules cover are anonymized. `,
      );
    });

    it('is told its way out: left out, or given the flag, everything is anonymized', async () => {
      for (const line of [
        [],
        ['--anonymize-everything'],
        ['--compliance', 'every_personal_field'],
      ]) {
        out = [];
        err = [];
        orgs();
        vi.stubEnv('SANDFORGE_ANONYMIZATION', 'everything');

        await main(argv(...line, '--dry-run', '--json'));

        const { plan } = JSON.parse(out.join('')) as { plan: ExecutionPlan };
        expect(plan.complianceFramework, line.join(' ')).toBe('every_personal_field');
        expect(err.join(''), line.join(' ')).not.toContain(FIRST);
      }
    });

    it('says nothing of a variable that asks for nothing', async () => {
      orgs();
      vi.stubEnv('SANDFORGE_ANONYMIZATION', 'standard');

      await main(argv('--compliance', 'none', '--dry-run', '--json'));

      expect(err.join('')).not.toContain('SANDFORGE_ANONYMIZATION');
    });
  });
});

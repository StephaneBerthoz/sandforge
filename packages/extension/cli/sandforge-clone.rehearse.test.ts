import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Connection, DescribeSObjectResult } from 'jsforce';
import { adminChangesOf, type ForgeRehearsal } from '@sandforge/shared';

vi.mock('../src/core/connection/sfRun.js', () => ({ askSf: vi.fn() }));
vi.mock('./sfSession.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./sfSession.js')>();
  return { ...actual, loadOrg: vi.fn(actual.loadOrg), makeConn: vi.fn(actual.makeConn) };
});

import { loadOrg, makeConn } from './sfSession.js';
import { asItExits } from './testing/refusalContract.js';
import { selectRows, type FakeRow } from '../src/test/fakeSoql.js';
import { main, parseArgs, rehearsalLines, rehearsalPlanLines } from './sandforge-clone';

/*
 * --rehearse: the clone read and prepared as a real run would, a sample of
 * its rows created in the target in composite calls each rolled back whole,
 * and the platform's verdict printed. Nothing the target is sent through the
 * run's writers.
 */

class ExitCalled extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${String(code)})`);
  }
}

const ACCOUNT = '001000000000001AAA';
const CONTACT = '003000000000001AAA';

function argv(...extra: string[]): string[] {
  return [
    'node',
    'sandforge-clone.ts',
    '--record',
    ACCOUNT,
    '--source',
    'SRC',
    '--target',
    'TGT',
    ...extra,
  ];
}

function object(
  name: string,
  keyPrefix: string,
  fields: Array<Record<string, unknown>>,
  childRelationships: Array<Record<string, unknown>> = [],
): DescribeSObjectResult {
  return {
    name,
    keyPrefix,
    createable: true,
    recordTypeInfos: [],
    childRelationships,
    fields: [
      { name: 'Id', type: 'id', createable: false, nillable: false },
      ...fields.map((f) => ({ type: 'string', createable: true, nillable: true, ...f })),
    ].map((f) => ({ referenceTo: [], relationshipName: null, cascadeDelete: false, ...f })),
  } as unknown as DescribeSObjectResult;
}

const DESCRIBES: Record<string, DescribeSObjectResult> = {
  Account: object(
    'Account',
    '001',
    [{ name: 'Name' }],
    [{ childSObject: 'Contact', field: 'AccountId', relationshipName: 'Contacts' }],
  ),
  Contact: object('Contact', '003', [
    { name: 'LastName' },
    { name: 'AccountId', type: 'reference', referenceTo: ['Account'] },
  ]),
};

/**
 * The contact's describe with a record type and a restricted picklist whose
 * active values are Gold and Silver, in both orgs.
 */
const RANKED_CONTACT = object('Contact', '003', [
  { name: 'LastName' },
  { name: 'AccountId', type: 'reference', referenceTo: ['Account'] },
  { name: 'RecordTypeId', type: 'reference', referenceTo: ['RecordType'] },
  {
    name: 'Level__c',
    type: 'picklist',
    restrictedPicklist: true,
    picklistValues: [
      { value: 'Gold', active: true },
      { value: 'Silver', active: true },
    ],
  },
]);

/** The contact's describe with its address. */
const CONTACT_WITH_EMAIL = object('Contact', '003', [
  { name: 'LastName' },
  { name: 'Email', type: 'email', length: 80 },
  { name: 'AccountId', type: 'reference', referenceTo: ['Account'] },
]);

const HALTED = {
  body: [{ errorCode: 'PROCESSING_HALTED', message: 'halted' }],
  httpStatusCode: 400,
};

/**
 * An org holding an account and its contact, running no automation. As a
 * target, it answers a composite call as the platform does: a contact the
 * `refuseContacts` flag refuses stops the call at its request, which keeps the
 * rows' verdicts; otherwise every request is stopped and the closing update
 * fails on its own.
 */
function fakeOrg({
  refuseContacts = false,
  sandbox = true,
  flows = false,
  partnerRecordType,
  refuseLevel = false,
  refusedEmail,
  commits = false,
}: {
  refuseContacts?: boolean;
  sandbox?: boolean;
  flows?: boolean;
  /**
   * The org's Partner record type of contacts: its contact is described with
   * a record type and a restricted Level__c, and holds Gold under Partner.
   */
  partnerRecordType?: string;
  /** The target refuses the contact's Level__c, as a record type that does not select it does. */
  refuseLevel?: boolean;
  /** The address the org's contact holds; as a target, the org refuses the address of any contact. */
  refusedEmail?: string;
  /**
   * The target commits the call: each row saved under an id of its object,
   * and the update that ends the call to roll it back saved too.
   */
  commits?: boolean;
} = {}) {
  const describes: Record<string, DescribeSObjectResult> = partnerRecordType
    ? { ...DESCRIBES, Contact: RANKED_CONTACT }
    : refusedEmail !== undefined
      ? { ...DESCRIBES, Contact: CONTACT_WITH_EMAIL }
      : DESCRIBES;
  const created: string[] = [];
  const composites: Array<{
    allOrNone: boolean;
    compositeRequest: Array<Record<string, unknown>>;
  }> = [];
  const page = (records: unknown[]) => ({ totalSize: records.length, done: true, records });
  const rows: Record<string, FakeRow[]> = {
    Account: [{ Id: ACCOUNT, Name: 'Example' }],
    Contact: [
      {
        Id: CONTACT,
        LastName: 'Key',
        AccountId: ACCOUNT,
        ...(partnerRecordType ? { RecordTypeId: partnerRecordType, Level__c: 'Gold' } : {}),
        ...(refusedEmail !== undefined ? { Email: refusedEmail } : {}),
      },
    ],
  };
  const conn = {
    version: '66.0',
    sobject: (name: string) => ({
      describe: async () => describes[name],
      create: async (records: unknown[]) => {
        created.push(name);
        return records.map(() => ({ id: '', success: true, errors: [] }));
      },
    }),
    describe$: async (name: string) => describes[name],
    describeGlobal: async () => ({
      sobjects: Object.values(describes).map(({ name, keyPrefix }) => ({ name, keyPrefix })),
    }),
    query: async (soql: string) => {
      if (soql === 'SELECT Id, IsSandbox FROM Organization LIMIT 1') {
        return page([{ Id: '00D000000000002AAA', IsSandbox: sandbox }]);
      }
      if (soql === 'SELECT OrganizationType FROM Organization LIMIT 1') {
        return page([{ OrganizationType: 'Enterprise Edition' }]);
      }
      if (soql.includes(' FROM FlowDefinitionView ')) {
        return page(
          flows && !soql.includes(" ProcessType = 'Workflow'")
            ? [
                {
                  ApiName: 'Contact_Welcome',
                  Label: 'Contact welcome',
                  TriggerType: 'RecordAfterSave',
                  RecordTriggerType: 'Create',
                  TriggerObjectOrEvent: { QualifiedApiName: 'Contact' },
                  ActiveVersionId: '301000000000001AAA',
                },
              ]
            : [],
        );
      }
      if (
        soql.startsWith(
          'SELECT Id, Name, DeveloperName, NamespacePrefix, SobjectType FROM RecordType ',
        )
      ) {
        return page(
          partnerRecordType
            ? [
                {
                  Id: partnerRecordType,
                  Name: 'Partner',
                  DeveloperName: 'Partner',
                  NamespacePrefix: null,
                  SobjectType: 'Contact',
                },
              ]
            : [],
        );
      }
      if (/ FROM (DuplicateRule|UserSetupEntityAccess|RecordType) /.test(soql)) return page([]);
      const counted = /^SELECT COUNT\(\) FROM (\w+)$/.exec(soql);
      if (counted) return { totalSize: (rows[counted[1]] ?? []).length, done: true, records: [] };
      return page(selectRows(rows, soql));
    },
    queryMore: async () => page([]),
    tooling: {
      query: async () => page([]),
      queryMore: async () => page([]),
    },
    request: async (request: unknown) => {
      const { method, url, body } = request as { method?: string; url?: string; body?: string };
      if (method !== 'POST' || url !== '/composite') return {};
      const sent = JSON.parse(body ?? '{}') as (typeof composites)[number];
      composites.push(sent);
      const collections = sent.compositeRequest.slice(0, -1);
      if (commits) {
        let made = 0;
        const saved = collections.map((sub) => ({
          body: (sub.body as { records: Array<{ attributes: { type: string } }> }).records.map(
            (r) => ({
              id: `${describes[r.attributes.type]?.keyPrefix ?? '001'}00000000000${++made}AAA`,
              success: true,
              errors: [],
            }),
          ),
          httpStatusCode: 200,
        }));
        return { compositeResponse: [...saved, { body: null, httpStatusCode: 204 }] };
      }
      const answers: unknown[] = collections.map(() => HALTED);
      const at = collections.findIndex((sub) =>
        ((sub.body as { records: Array<{ attributes: { type: string } }> }).records ?? []).some(
          (r) => r.attributes.type === 'Contact',
        ),
      );
      if ((refuseContacts || refuseLevel || refusedEmail !== undefined) && at !== -1) {
        const records = (collections[at].body as { records: unknown[] }).records;
        const error = refuseLevel
          ? {
              statusCode: 'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST',
              message: 'bad value for restricted picklist field: Gold',
              fields: ['Level__c'],
            }
          : refusedEmail !== undefined
            ? { statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION', message: 'No', fields: ['Email'] }
            : { statusCode: 'REQUIRED_FIELD_MISSING', message: 'Champs requis', fields: ['Email'] };
        answers[at] = {
          body: records.map(() => ({ success: false, errors: [error] })),
          httpStatusCode: 200,
        };
        answers.push(HALTED);
      } else {
        answers.push({ body: [{ errorCode: 'NOT_FOUND', message: 'x' }], httpStatusCode: 404 });
      }
      return { compositeResponse: answers };
    },
  };
  return { conn: conn as unknown as Connection, created, composites };
}

describe('sandforge-clone --rehearse', () => {
  let printed: string[];
  let stdout: string;
  let stderr: string;
  let orgs: { SRC: ReturnType<typeof fakeOrg>; TGT: ReturnType<typeof fakeOrg> };

  function withOrgs(target = fakeOrg(), source = fakeOrg()): void {
    orgs = { SRC: source, TGT: target };
    vi.mocked(loadOrg).mockImplementation(async (alias) => ({
      alias,
      username: '',
      instanceUrl: `https://${alias.toLowerCase()}.example.com`,
      accessToken: 'token',
    }));
    vi.mocked(makeConn).mockImplementation((org) => orgs[org.alias as keyof typeof orgs].conn);
  }

  async function run(args: string[]): Promise<number | undefined> {
    try {
      await main(args);
      return undefined;
    } catch (err: unknown) {
      if (err instanceof ExitCalled) return err.code;
      throw err;
    }
  }

  beforeEach(() => {
    printed = [];
    stdout = '';
    stderr = '';
    vi.spyOn(console, 'log').mockImplementation((line: unknown) => {
      printed.push(String(line));
    });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      stdout += String(chunk);
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
      stderr += String(chunk);
      return true;
    });
    vi.spyOn(process, 'exit').mockImplementation((code?: string | number | null) => {
      throw new ExitCalled(typeof code === 'number' ? code : undefined);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('prints the cost and the verdicts, creates nothing through the run’s writers, and ends with 0', async () => {
    withOrgs();
    expect(await run(argv('--rehearse', '--skip-preflight'))).toBeUndefined();
    expect(orgs.TGT.created).toEqual([]);
    expect(orgs.TGT.composites).toHaveLength(1);
    expect(orgs.TGT.composites[0].allOrNone).toBe(true);
    expect(printed).toContain(
      'rehearsal: 2 of the 2 record(s) the run would create, created in TGT and rolled back with each call',
    );
    expect(printed).toContain(
      'rehearsed in TGT: 2 judged, 2 would save, 0 refused, 0 not judged (1 call(s), every write rolled back)',
    );
  });

  it('prints each refusal with its status code, field and rows', async () => {
    withOrgs(fakeOrg({ refuseContacts: true }));
    expect(await run(argv('--rehearse', '--skip-preflight'))).toBeUndefined();
    expect(printed).toContain(
      'rehearsed in TGT: 2 judged, 1 would save, 1 refused, 0 not judged (1 call(s), every write rolled back)',
    );
    expect(printed).toContain('  REFUSED  Contact.Email: REQUIRED_FIELD_MISSING, 1 row(s)');
  });

  it('gives the verdicts under rehearsal with --json, stdout carrying the JSON alone', async () => {
    withOrgs();
    expect(await run(argv('--rehearse', '--skip-preflight', '--json'))).toBeUndefined();
    expect(printed).toEqual([]);
    const summary = JSON.parse(stdout) as { action: string; rehearsal: ForgeRehearsal };
    expect(summary.action).toBe('rehearse');
    expect(summary.rehearsal).toMatchObject({ rows: 2, judged: 2, passed: 2, calls: 1 });
  });

  it('answers a call the target committed with the records it left, by their ids, under --json, exit 1', async () => {
    withOrgs(fakeOrg({ commits: true }));
    const line = argv('--rehearse', '--skip-preflight', '--json');

    const code = await run(line);

    expect(code).toBe(1);
    // Its sentence on stderr, as it was.
    expect(stderr).toContain(
      'A rehearsal call was not rolled back: the 2 record(s) it created stay in the target ' +
        '(001000000000001AAA, 003000000000002AAA). The rehearsal stopped there; delete them from ' +
        'the target.',
    );
    // What stdout answers as the process exits: the rehearsal's own document,
    // never a failure answered for it, which says its ids as a count.
    const answered = asItExits('sandforge-clone', line.slice(2), { code: 1, stdout, stderr });
    const answer = JSON.parse(answered.stdout) as Record<string, unknown>;
    expect(answer).toMatchObject({
      tool: 'sandforge-clone',
      action: 'rehearse',
      source: 'SRC',
      target: 'TGT',
      error: 'REHEARSAL_NOT_ROLLED_BACK',
      rehearsal: {
        notRolledBack: {
          ids: ['001000000000001AAA', '003000000000002AAA'],
          objects: [
            { objectApiName: 'Account', created: 1 },
            { objectApiName: 'Contact', created: 1 },
          ],
        },
      },
    });
    expect(answer).not.toHaveProperty('refused');
  });

  it("says why the target refused a restricted picklist's value, from its describe: the record type does not select it", async () => {
    // The target's field holds Gold, and the contact goes in as a Partner:
    // the refusal said no reason, and the list for the target's admin said
    // "add or activate the value" where the fix is selecting it for Partner.
    withOrgs(
      fakeOrg({ partnerRecordType: '012000000000002AAA', refuseLevel: true }),
      fakeOrg({ partnerRecordType: '012000000000001AAA' }),
    );

    expect(await run(argv('--rehearse', '--skip-preflight', '--json'))).toBeUndefined();

    const { rehearsal } = JSON.parse(stdout) as { rehearsal: ForgeRehearsal };
    expect(rehearsal.gaps).toEqual([
      expect.objectContaining({
        kind: 'picklist_value_refused',
        objectApiName: 'Contact',
        field: 'Level__c',
        recordType: 'Partner',
        value: 'Gold',
        detail: expect.objectContaining({ reason: 'record-type' }) as unknown,
      }),
    ]);
    expect(adminChangesOf(rehearsal.gaps)).toEqual([
      expect.objectContaining({
        objectApiName: 'Contact',
        recordType: 'Partner',
        changes: [expect.objectContaining({ change: 'select_picklist_value', value: 'Gold' })],
      }),
    ]);
  });

  it.each([
    [[], ' (a real run first tries it again with another form', 'ignore'],
    [['--keep-contact-points'], ' (a real run writes it again without the field)', 'leave_empty'],
  ])(
    'says what the run does with an address under .invalid in the source that a rule refuses: %j',
    async (flags, words, defaultDecision) => {
      withOrgs(
        fakeOrg({ refusedEmail: 'joe@acme.com.invalid' }),
        fakeOrg({ refusedEmail: 'jane@acme.com.invalid' }),
      );

      expect(await run(argv('--rehearse', '--skip-preflight', ...flags))).toBeUndefined();
      expect(printed.find((line) => line.startsWith('  refused  Contact.Email'))).toContain(words);

      expect(await run(argv('--rehearse', '--skip-preflight', '--json', ...flags))).toBeUndefined();
      const { rehearsal } = JSON.parse(stdout) as { rehearsal: ForgeRehearsal };
      expect(rehearsal.gaps).toMatchObject([{ field: 'Email', defaultDecision }]);
    },
  );

  it('says refused, with nothing tried again, a contact whose address the target holds already', async () => {
    const holding = () => fakeOrg({ refusedEmail: 'jane@acme.com.invalid' });
    withOrgs(holding(), holding());

    expect(await run(argv('--rehearse', '--skip-preflight'))).toBeUndefined();
    expect(printed).toContain(
      '  REFUSED  Contact.Email: FIELD_CUSTOM_VALIDATION_EXCEPTION, 1 row(s)',
    );
  });

  it('sends nothing to a target that runs automation on insert without --accept-automation', async () => {
    withOrgs(fakeOrg({ flows: true }));
    expect(await run(argv('--rehearse', '--skip-preflight'))).toBe(1);
    expect(orgs.TGT.composites).toEqual([]);
  });

  it('sends nothing to a production org', async () => {
    withOrgs(fakeOrg({ sandbox: false }));
    expect(await run(argv('--rehearse', '--skip-preflight'))).toBe(1);
    expect(stderr).toContain('is a production org');
    expect(orgs.TGT.composites).toEqual([]);
  });

  it('refuses what a rehearsal cannot do', () => {
    for (const flag of ['--dry-run', '--upsert', '--files', '--list-objects']) {
      stderr = '';
      expect(() => parseArgs(argv('--rehearse', flag))).toThrow(ExitCalled);
      expect(stderr).toBe(`--rehearse does not go with ${flag}.\n`);
    }
    expect(parseArgs(argv('--rehearse')).rehearse).toBe(true);
    expect(parseArgs(argv()).rehearse).toBe(false);
  });
});

describe("a rehearsal's lines", () => {
  it('say the records created of those the run would, the calls, and the objects', () => {
    expect(
      rehearsalPlanLines(
        {
          rows: 300,
          sampled: 4,
          updates: [],
          calls: 1,
          maxCalls: 5,
          objects: [{ objectApiName: 'Case', rows: 4 }],
        },
        'TGT',
      ),
    ).toEqual([
      'rehearsal: 4 of the 300 record(s) the run would create, created in TGT and rolled back with each call',
      '  1 composite call(s), 5 at most if a call stops at a refused record',
      `  ${'Case'.padEnd(40)} 4`,
    ]);
  });

  it('say the updates it makes of the records it creates, per object', () => {
    expect(
      rehearsalPlanLines(
        {
          rows: 30,
          sampled: 30,
          updates: [
            { objectApiName: 'Order', updates: 2 },
            { objectApiName: 'Account', updates: 1 },
          ],
          calls: 1,
          maxCalls: 5,
          objects: [{ objectApiName: 'Order', rows: 30 }],
        },
        'TGT',
      )[1],
    ).toBe(
      '  and 3 update(s) the run makes after its inserts, each in the call that creates its ' +
        'record: Order 2, Account 1',
    );
  });

  it('say of a rule at the top of the page what the run tries for the row, as no certainty', () => {
    const lines = rehearsalLines(
      {
        gaps: [
          {
            id: 'x',
            kind: 'rehearsal_refusal',
            severity: 'warning',
            source: 'rehearsal',
            objectApiName: 'Contact',
            value: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
            rows: 1,
            detail: {
              statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
              rule: 'No_Invalid',
              readsUnreachable: ['Email'],
            },
            decisions: ['exclude_object', 'ignore'],
          },
        ],
        rows: 1,
        sampled: 1,
        judged: 1,
        passed: 0,
        notJudged: 0,
        notJudgedWhy: [],
        updates: 0,
        updatesJudged: 0,
        updatesPassed: 0,
        updatesNotRehearsed: 0,
        calls: 1,
        plannedCalls: 1,
      },
      'TGT',
    );
    expect(lines).toContain(
      '  refused  Contact: FIELD_CUSTOM_VALIDATION_EXCEPTION, 1 row(s) (its rule reads Email, which ' +
        'the run writes unreachable: a real run tries it again with another form that reaches no ' +
        'one, then without the field unless the target requires it; refused each time, the row ' +
        'stays out)',
    );
  });

  it('say a refused value with its record type, the rows of the run it stands for, and what was not judged', () => {
    const lines = rehearsalLines(
      {
        gaps: [
          {
            id: 'x',
            kind: 'picklist_value_refused',
            severity: 'warning',
            source: 'rehearsal',
            objectApiName: 'Case',
            field: 'Origin',
            recordType: 'Support',
            value: 'Fax',
            rows: 1,
            detail: {
              statusCode: 'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST',
              rowsOfTheRun: 40,
              writtenWithoutTheField: true,
            },
            decisions: ['map_value'],
          },
        ],
        rows: 60,
        sampled: 3,
        judged: 2,
        passed: 1,
        notJudged: 1,
        notJudgedWhy: [{ objectApiName: 'CaseComment', rows: 1, reason: 'parent_refused' }],
        updates: 2,
        updatesJudged: 0,
        updatesPassed: 0,
        updatesNotRehearsed: 2,
        calls: 1,
        plannedCalls: 1,
      },
      'TGT',
    );
    expect(lines).toEqual([
      'rehearsed in TGT: 2 judged, 1 would save, 1 refused, 1 not judged (1 call(s), every write rolled back)',
      '  refused  Case.Origin "Fax" (record type Support): INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST, 1 row(s), 40 in the run (a real run writes it again without the field)',
      '  not judged  CaseComment: 1 row(s), a record it names, or goes with, was refused',
      '  not rehearsed: 2 of the 2 update(s) the run makes after its inserts',
    ]);
  });

  it('say the rows linked to a record the target holds apart from the refused, as the run links them', () => {
    const lines = rehearsalLines(
      {
        gaps: [
          {
            id: 'unique_value_collision|Account|||',
            kind: 'unique_value_collision',
            severity: 'warning',
            source: 'rehearsal',
            objectApiName: 'Account',
            rows: 1,
            detail: {
              statusCode: 'DUPLICATE_VALUE',
              rowsOfTheRun: 1,
              linkedToTheRecordItNames: true,
            },
            decisions: ['exclude_object', 'ignore'],
            defaultDecision: 'ignore',
          },
        ],
        rows: 39,
        sampled: 39,
        judged: 39,
        passed: 38,
        linked: 1,
        notJudged: 0,
        notJudgedWhy: [],
        updates: 0,
        updatesJudged: 0,
        updatesPassed: 0,
        updatesNotRehearsed: 0,
        calls: 2,
        plannedCalls: 1,
      },
      'TGT',
    );
    expect(lines).toEqual([
      'rehearsed in TGT: 39 judged, 38 would save, 1 linked to a record the target holds, ' +
        '0 refused, 0 not judged (2 call(s), every write rolled back)',
      '  refused  Account: DUPLICATE_VALUE, 1 row(s) (a real run links it to the record the target holds)',
    ]);
  });

  it('say what the run links to the records the platform writes itself, in the words of its end, and why no row names one', () => {
    const verdicts = {
      gaps: [],
      rows: 9,
      sampled: 9,
      judged: 8,
      passed: 8,
      notJudged: 4,
      notJudgedWhy: [
        { objectApiName: 'Line_Note__c', rows: 1, reason: 'platform_record' as const },
        { objectApiName: 'AccountContactRelation', rows: 3, reason: 'record_linked' as const },
        { objectApiName: 'TaskRelation', rows: 2, reason: 'record_linked' as const },
      ],
      updates: 0,
      updatesJudged: 0,
      updatesPassed: 0,
      updatesNotRehearsed: 0,
      calls: 1,
      plannedCalls: 1,
    };
    const lines = rehearsalLines(
      {
        ...verdicts,
        writtenByThePlatform: [
          { objectApiName: 'AccountContactRelation', rows: 2 },
          { objectApiName: 'Task', rows: 1 },
        ],
      },
      'TGT',
    );
    expect(lines.slice(1)).toEqual([
      '  linked, not sent: 2 would be written by the platform with their contact; ' +
        '1 would be written by the platform with their email',
      '  not judged  Line_Note__c: 1 row(s), a record it names is one the platform writes, ' +
        'whose id no call knows',
      '  not judged  AccountContactRelation: 3 row(s), the record it goes with is linked to one ' +
        'that exists: a run links it to the row it finds there, or sends it; of a contact the ' +
        'target holds without an account it writes none, counts it as failed and says why: give ' +
        'that contact an account first',
      '  not judged  TaskRelation: 2 row(s), the record it goes with is linked to one ' +
        'that exists: a run links it to the row it finds there, or sends it',
    ]);
    expect(rehearsalLines(verdicts, 'TGT').join('\n')).not.toContain('by the platform');
  });

  it('say a row a duplicate rule refused is linked only if matched as read, when the run writes its own values', () => {
    const lines = rehearsalLines(
      {
        gaps: [
          {
            id: 'rehearsal_refusal|Contact|||DUPLICATES_DETECTED',
            kind: 'rehearsal_refusal',
            severity: 'warning',
            source: 'rehearsal',
            objectApiName: 'Contact',
            value: 'DUPLICATES_DETECTED',
            rows: 1,
            detail: {
              statusCode: 'DUPLICATES_DETECTED',
              rowsOfTheRun: 1,
              linkedIfMatchedAsRead: true,
            },
            decisions: ['exclude_object', 'ignore'],
          },
        ],
        rows: 2,
        sampled: 2,
        judged: 2,
        passed: 1,
        linked: 0,
        linkedIfMatchedAsRead: 1,
        notJudged: 0,
        notJudgedWhy: [],
        updates: 0,
        updatesJudged: 0,
        updatesPassed: 0,
        updatesNotRehearsed: 0,
        calls: 1,
        plannedCalls: 1,
      },
      'TGT',
    );
    expect(lines[0]).toContain(
      '2 judged, 1 would save, 1 linked only if a duplicate rule matched them on values ' +
        'written as read, 0 refused, 0 not judged',
    );
    expect(lines[1]).toBe(
      '  refused  Contact: DUPLICATES_DETECTED, 1 row(s) (a real run links it to the record the ' +
        'target holds only if the duplicate rule matched it on values written as read, and ' +
        'refuses it otherwise)',
    );
  });

  it('say how many of the rows a duplicate rule refused a real run leaves refused, past those it sends again', () => {
    const [verdicts, line] = rehearsalLines(
      {
        gaps: [
          {
            id: 'rehearsal_refusal|Contact|||DUPLICATES_DETECTED',
            kind: 'rehearsal_refusal',
            severity: 'blocking',
            source: 'rehearsal',
            objectApiName: 'Contact',
            value: 'DUPLICATES_DETECTED',
            rows: 1,
            detail: {
              statusCode: 'DUPLICATES_DETECTED',
              rowsOfTheRun: 1000,
              linkedIfMatchedAsRead: true,
              sentAgainAlone: 200,
              leftRefused: 800,
            },
            decisions: ['exclude_object', 'ignore'],
          },
        ],
        rows: 1000,
        sampled: 1,
        judged: 1,
        passed: 0,
        linked: 0,
        linkedIfMatchedAsRead: 1,
        notJudged: 0,
        notJudgedWhy: [],
        updates: 0,
        updatesJudged: 0,
        updatesPassed: 0,
        updatesNotRehearsed: 0,
        calls: 1,
        plannedCalls: 1,
      },
      'TGT',
    );
    expect(verdicts).toContain('1 judged, 0 would save');
    expect(line).toBe(
      '  REFUSED  Contact: DUPLICATES_DETECTED, 1 row(s), 1000 in the run (a real run links it to ' +
        'the record the target holds only if the duplicate rule matched it on values written as ' +
        'read, and refuses it otherwise; it sends 200 such rows of Contact again at most, each ' +
        'on its own, to learn that record, and refuses the 800 others)',
    );
  });

  it('say the updates judged, and an update refused apart from the rows', () => {
    const lines = rehearsalLines(
      {
        gaps: [
          {
            id: 'rehearsal_update_refusal|Order|Status||FIELD_CUSTOM_VALIDATION_EXCEPTION',
            kind: 'rehearsal_update_refusal',
            severity: 'warning',
            source: 'rehearsal',
            objectApiName: 'Order',
            field: 'Status',
            value: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
            rows: 1,
            detail: { statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION', rowsOfTheRun: 12 },
            decisions: ['exclude_object', 'ignore'],
          },
        ],
        rows: 20,
        sampled: 20,
        judged: 20,
        passed: 20,
        notJudged: 0,
        notJudgedWhy: [],
        updates: 14,
        updatesJudged: 2,
        updatesPassed: 1,
        updatesNotRehearsed: 1,
        calls: 2,
        plannedCalls: 1,
      },
      'TGT',
    );
    expect(lines).toEqual([
      'rehearsed in TGT: 20 judged, 20 would save, 0 refused, 0 not judged; 2 update(s) judged, ' +
        '1 would save, 1 refused (2 call(s), every write rolled back)',
      '  refused on update  Order.Status: FIELD_CUSTOM_VALIDATION_EXCEPTION, 1 update(s), 12 in ' +
        'the run (the record goes in without what the update gives it)',
      '  not rehearsed: 1 of the 14 update(s) the run makes after its inserts',
    ]);
  });
});

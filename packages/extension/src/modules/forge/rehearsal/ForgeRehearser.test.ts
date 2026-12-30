import { describe, it, expect, vi } from 'vitest';
import type {
  ForgeConfig,
  ForgeGraph,
  ForgeGraphNode,
  ForgeRehearsalProgress,
} from '@sandforge/shared';
import { gapLiftedBy } from '@sandforge/shared';
import type { FieldInfo, ForgeExecutorDeps } from '../ForgeExecutor.js';
import type { GraphDiscoveryService } from '../GraphDiscoveryService.js';
import { ForgeRehearser, targetRecordTypesOf, type ForgeRehearserDeps } from './ForgeRehearser.js';
import { RehearsalCancelledError } from './rehearse.js';
import { selectRows, type FakeRow } from '../../../test/fakeSoql.js';
import { TeamSellingOrg } from '../../../test/teamSellingOrg.js';
import { ValidationRulesOrg } from '../../../test/validationRulesOrg.js';

type Composite = ForgeRehearserDeps['composite'];

vi.mock('../../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/** A fake id: the object's prefix, then a counter. */
const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const ACCOUNT_ID = id('001', 1);

const field = (name: string, overrides: Partial<FieldInfo> = {}): FieldInfo => ({
  name,
  queryable: true,
  createable: name !== 'Id',
  isReference: false,
  ...overrides,
});

const FIELDS: Record<string, FieldInfo[]> = {
  Account: [field('Id'), field('Name')],
  Contact: [
    field('Id'),
    field('LastName'),
    field('Email', { type: 'email', length: 80 }),
    field('AccountId', { isReference: true, referenceTo: ['Account'], nillable: true }),
  ],
};

function node(objectApiName: string, level: number): ForgeGraphNode {
  return {
    objectApiName,
    recordCount: 1,
    fieldCount: 3,
    status: 'idle',
    progress: 0,
    included: true,
    piiFields: [],
    anonymizeFields: [],
    level,
    successCount: 0,
    failureCount: 0,
    errors: [],
    createableFieldCount: 2,
    estimatedSizeMB: 0,
    estimatedApiCalls: 1,
    batchStrategy: 'rest',
  };
}

const GRAPH: ForgeGraph = {
  nodes: [node('Account', 0), node('Contact', 1)],
  edges: [
    {
      sourceObject: 'Account',
      targetObject: 'Contact',
      relationshipName: 'Contacts',
      type: 'lookup',
    },
  ],
  totalRecords: 2,
  estimatedSizeMB: 0,
  estimatedDurationSeconds: 0,
};

const CONFIG: ForgeConfig = {
  inputMode: 'record',
  recordId: ACCOUNT_ID,
  depth: 'direct',
  sourceOrgId: 'src',
  targetOrgId: 'tgt',
  anonymizePII: false,
  skipEmpty: true,
  batchSize: 'auto',
};

/** The run's deps: a source holding an account and its contact, and writers that must never be called. */
function reads(): ForgeExecutorDeps {
  return {
    describeFields: vi.fn(async (_org: string, object: string) => FIELDS[object] ?? []),
    queryRecords: vi.fn(async (org: string, soql: string) => {
      if (org !== 'src') return [];
      if (/FROM Account\b/.test(soql)) return [{ Id: ACCOUNT_ID, Name: 'Acme' }];
      if (/FROM Contact\b/.test(soql)) {
        return [
          {
            Id: id('003', 1),
            LastName: 'Example',
            Email: 'jane@example.com',
            AccountId: ACCOUNT_ID,
          },
        ];
      }
      return [];
    }),
    insertRecords: vi.fn(async () => {
      throw new Error('the run’s writer was called');
    }),
    updateRecords: vi.fn(async () => {
      throw new Error('the run’s writer was called');
    }),
    describeObject: vi.fn(async (_org: string, object: string) => ({
      keyPrefix: object === 'Account' ? '001' : '003',
      recordTypes: [],
    })),
  };
}

const HALTED = {
  body: [{ errorCode: 'PROCESSING_HALTED', message: 'halted' }],
  httpStatusCode: 400,
};

/** A target that creates every row: every request stopped, the closing update failing on its own. */
function everyRowPasses() {
  return vi.fn<Composite>(async (_org, body) => ({
    compositeResponse: [
      ...body.compositeRequest.slice(0, -1).map(() => HALTED),
      { body: [{ errorCode: 'NOT_FOUND', message: 'x' }], httpStatusCode: 404 },
    ],
  }));
}

function rehearser(run: ForgeExecutorDeps, composite: ReturnType<typeof everyRowPasses>) {
  return new ForgeRehearser({
    reads: run,
    discoveryService: { personalFields: vi.fn(() => []) } as unknown as GraphDiscoveryService,
    composite,
    apiPath: async () => '/services/data/v66.0',
  });
}

describe('a rehearsal of a run, through the run’s own executor', () => {
  it('sends the rows as the run would write them, the contact naming the account its call creates', async () => {
    const run = reads();
    const composite = everyRowPasses();
    const result = await rehearser(run, composite).rehearse(GRAPH, CONFIG, {
      confirm: async () => {},
    });
    expect(result).toMatchObject({ rows: 2, judged: 2, passed: 2, calls: 1 });
    const [, body, headers] = composite.mock.calls[0];
    const records = body.compositeRequest
      .slice(0, -1)
      .map((sub) => (sub.body as { records: Array<Record<string, unknown>> }).records);
    expect(records[0]).toEqual([{ attributes: { type: 'Account' }, Name: 'Acme' }]);
    expect(records[1][0]).toMatchObject({
      attributes: { type: 'Contact' },
      LastName: 'Example',
      AccountId: '@{rows0[0].id}',
    });
    // Neutralized as the run neutralizes it: never the address the source holds.
    expect(records[1][0]['Email']).not.toBe('jane@example.com');
    expect(String(records[1][0]['Email'])).toMatch(/\.invalid$/);
    expect(headers).toEqual({
      'Sforce-Duplicate-Rule-Header': 'allowSave=true; includeRecordDetails=true',
      'Sforce-Auto-Assign': 'FALSE',
    });
    expect(run.insertRecords).not.toHaveBeenCalled();
    expect(run.updateRecords).not.toHaveBeenCalled();
  });

  it.each([
    ['anonymizes the field the org alone classifies', true, 1],
    ['asks nothing of the org, of a run that does not anonymize,', false, 0],
  ])('%s on an object met only as the rows are read', async (_what, anonymizePII, asks) => {
    const run = reads();
    const REGION = id('a0R', 1);
    const region = { isReference: true, referenceTo: ['Region__c'], nillable: false };
    vi.mocked(run.describeFields).mockImplementation(async (_org, object) =>
      object === 'Region__c'
        ? [field('Id'), field('Name'), field('Origin_Note__c')]
        : [
            ...(FIELDS[object] ?? []),
            ...(object === 'Contact' ? [field('Region__c', region)] : []),
          ],
    );
    const { queryRecords } = reads();
    vi.mocked(run.queryRecords).mockImplementation(async (org, soql) =>
      org === 'src' && /FROM Region__c\b/.test(soql)
        ? [{ Id: REGION, Name: 'North', Origin_Note__c: 'Zelda Quartz' }]
        : (await queryRecords(org, soql)).map((row) =>
            /FROM Contact\b/.test(soql) ? { ...row, Region__c: REGION } : row,
          ),
    );
    const readClassification = vi.fn(async () => ({
      objects: [
        {
          objectApiName: 'Region__c',
          fields: {
            Origin_Note__c: { classification: 'PII' as const, complianceGroups: ['GDPR'] },
          },
        },
      ],
      requests: 1,
      refused: [],
    }));
    const composite = everyRowPasses();
    const result = await new ForgeRehearser({
      reads: run,
      discoveryService: {
        personalFields: vi.fn(() => []),
        readClassification,
      } as unknown as GraphDiscoveryService,
      composite,
      apiPath: async () => '/services/data/v66.0',
    }).rehearse(GRAPH, { ...CONFIG, anonymizePII }, { confirm: async () => {} });

    expect(result.rows).toBe(3);
    expect(readClassification).toHaveBeenCalledTimes(asks);
    const sent = JSON.stringify(composite.mock.calls);
    expect(sent).toContain('North');
    expect(sent.includes('Zelda Quartz')).toBe(!anonymizePII);
  });

  it('goes through the write stage of a config that asks for a simulation', async () => {
    const composite = everyRowPasses();
    const result = await rehearser(reads(), composite).rehearse(
      GRAPH,
      { ...CONFIG, dryRun: true },
      { confirm: async () => {} },
    );
    expect(result.rows).toBe(2);
    expect(composite).toHaveBeenCalledTimes(1);
  });

  it.each([
    [undefined, 'jane@acme.com.invalid', 'ignore', true],
    // Read under .invalid from a sandbox an earlier clone filled, and kept so.
    [true, 'jane@acme.com.invalid', 'leave_empty', undefined],
  ])(
    'says a refused address goes in another form first only of a run that keeps none as read (keepContactPoints: %s)',
    async (keepContactPoints, address, defaultDecision, otherFormsFirst) => {
      const run = reads();
      vi.mocked(run.queryRecords).mockImplementation(async (org, soql) => {
        if (org !== 'src') return [];
        if (/FROM Account\b/.test(soql)) return [{ Id: ACCOUNT_ID, Name: 'Acme' }];
        if (!/FROM Contact\b/.test(soql)) return [];
        return [{ Id: id('003', 1), LastName: 'Roe', Email: address, AccountId: ACCOUNT_ID }];
      });
      const errors = [
        { statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION', message: 'No', fields: ['Email'] },
      ];
      const composite = vi.fn<Composite>(async () => ({
        compositeResponse: [
          HALTED,
          { body: [{ success: false, errors }], httpStatusCode: 200 },
          HALTED,
        ],
      }));

      const result = await rehearser(run, composite).rehearse(
        GRAPH,
        { ...CONFIG, ...(keepContactPoints ? { keepContactPoints } : {}) },
        { confirm: async () => {} },
      );

      expect(result.gaps).toMatchObject([
        { field: 'Email', defaultDecision, detail: { writtenWithoutTheField: true } },
      ]);
      expect(result.gaps[0].detail?.['otherFormsFirst']).toBe(otherFormsFirst);
    },
  );

  it('lets the target’s assignment rules apply only when the run asks for them', async () => {
    const composite = everyRowPasses();
    await rehearser(reads(), composite).rehearse(
      GRAPH,
      { ...CONFIG, applyAssignmentRules: true },
      { confirm: async () => {} },
    );
    expect(composite.mock.calls[0][2]['Sforce-Auto-Assign']).toBe('TRUE');
    const sub = composite.mock.calls[0][1].compositeRequest[0];
    expect(sub.httpHeaders?.['Sforce-Auto-Assign']).toBe('TRUE');
  });

  it('says the objects it reads, then waits on the user, before the first call', async () => {
    const progress: ForgeRehearsalProgress[] = [];
    const composite = everyRowPasses();
    const confirm = vi.fn(async () => {
      expect(composite).not.toHaveBeenCalled();
    });
    await rehearser(reads(), composite).rehearse(GRAPH, CONFIG, {
      confirm,
      onProgress: (p) => progress.push(p),
    });
    expect(progress.some((p) => p.phase === 'reading' && p.objectApiName === 'Contact')).toBe(true);
    expect(progress.findIndex((p) => p.phase === 'confirming')).toBeGreaterThan(
      progress.findIndex((p) => p.phase === 'reading'),
    );
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ rows: 2, calls: 1 }));
  });

  it('stops reading once its signal is aborted, sends nothing and says it was cancelled', async () => {
    const base = reads();
    const controller = new AbortController();
    // Cancelled from Live Operations as the source is read.
    const run: ForgeExecutorDeps = {
      ...base,
      queryRecords: vi.fn(async (org: string, soql: string) => {
        controller.abort();
        return base.queryRecords(org, soql);
      }),
    };
    const composite = everyRowPasses();
    const confirm = vi.fn(async () => {});

    await expect(
      rehearser(run, composite).rehearse(GRAPH, CONFIG, { confirm, signal: controller.signal }),
    ).rejects.toBeInstanceOf(RehearsalCancelledError);
    // Stopped where it was: the contacts were never read.
    const read = vi.mocked(run.queryRecords).mock.calls.map(([, soql]) => soql);
    expect(read.some((soql) => /FROM Account\b/.test(soql))).toBe(true);
    expect(read.some((soql) => /FROM Contact\b/.test(soql))).toBe(false);
    expect(confirm).not.toHaveBeenCalled();
    expect(composite).not.toHaveBeenCalled();
  });

  it('names a refused value’s record type by the run’s record type table', async () => {
    const run = reads();
    vi.mocked(run.queryRecords).mockImplementation(async (org, soql) => {
      if (org !== 'src') return [];
      if (/FROM Account\b/.test(soql)) return [{ Id: ACCOUNT_ID, Name: 'Acme' }];
      return [];
    });
    const composite = vi.fn<Composite>(async () => ({
      compositeResponse: [
        {
          body: [
            {
              success: false,
              errors: [
                {
                  statusCode: 'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST',
                  message: 'x',
                  fields: ['Name'],
                },
              ],
            },
          ],
          httpStatusCode: 200,
        },
        HALTED,
      ],
    }));
    const result = await rehearser(run, composite).rehearse(GRAPH, CONFIG, {
      confirm: async () => {},
      recordTypeMappings: [],
    });
    expect(result.gaps[0]).toMatchObject({ kind: 'picklist_value_refused', value: 'Acme' });
  });

  it('says why the target refused a value, from the describe the run holds of the target', async () => {
    // The target's field holds the value; the record type the row goes in
    // with does not select it.
    const SOURCE_TYPE = id('012', 1);
    const TARGET_TYPE = id('012', 2);
    const withType = [
      field('Id'),
      field('RecordTypeId', { isReference: true, referenceTo: ['RecordType'], nillable: true }),
    ];
    const run = reads();
    vi.mocked(run.describeFields).mockImplementation(async (org, object) => {
      if (object !== 'Account') return FIELDS[object] ?? [];
      return org === 'tgt'
        ? [...withType, field('Name', { picklistValues: ['Acme', 'Globex'] })]
        : [...withType, field('Name')];
    });
    vi.mocked(run.queryRecords).mockImplementation(async (org, soql) => {
      if (org !== 'src') return [];
      if (/FROM Account\b/.test(soql)) {
        return [{ Id: ACCOUNT_ID, Name: 'Acme', RecordTypeId: SOURCE_TYPE }];
      }
      return [];
    });
    const composite = vi.fn<Composite>(async () => ({
      compositeResponse: [
        {
          body: [
            {
              success: false,
              errors: [
                {
                  statusCode: 'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST',
                  message: 'x',
                  fields: ['Name'],
                },
              ],
            },
          ],
          httpStatusCode: 200,
        },
        HALTED,
      ],
    }));

    const result = await rehearser(run, composite).rehearse(GRAPH, CONFIG, {
      confirm: async () => {},
      recordTypeMappings: [
        { sourceId: SOURCE_TYPE, targetId: TARGET_TYPE, developerName: 'Partner' },
      ],
    });

    expect(result.gaps[0]).toMatchObject({
      kind: 'picklist_value_refused',
      recordType: 'Partner',
      value: 'Acme',
      detail: expect.objectContaining({ reason: 'record-type' }),
    });
  });

  it.each([
    'A name is required.',
    // Its words come back from the org with entities in place of some characters.
    'A "real" name is required: <first> & <last>.',
  ])(
    "names the target's validation rule a refusal is of, which Review says lifted when the ticked mute lifts it: %s",
    async (message) => {
      const run = reads();
      vi.mocked(run.queryRecords).mockImplementation(async (org, soql) => {
        if (org !== 'src') return [];
        if (/FROM Account\b/.test(soql)) return [{ Id: ACCOUNT_ID, Name: 'Acme' }];
        return [];
      });
      const composite = vi.fn<Composite>(async () => ({
        compositeResponse: [
          {
            body: [
              {
                success: false,
                errors: [ValidationRulesOrg.refusal(message, ['Name'])],
              },
            ],
            httpStatusCode: 200,
          },
          HALTED,
        ],
      }));
      const validationRules = vi.fn(async () => [
        {
          objectApiName: 'Account',
          name: 'Name_Required',
          message,
          field: 'Name',
        },
      ]);

      const result = await new ForgeRehearser({
        reads: run,
        discoveryService: { personalFields: vi.fn(() => []) } as unknown as GraphDiscoveryService,
        composite,
        apiPath: async () => '/services/data/v66.0',
        validationRules,
      }).rehearse(GRAPH, CONFIG, { confirm: async () => {} });

      expect(validationRules).toHaveBeenCalledWith('tgt', ['Account']);
      expect(result.gaps[0].detail?.['rule']).toBe('Name_Required');
      expect(
        gapLiftedBy(result.gaps[0], [
          {
            objectApiName: 'Account',
            kind: 'validationRule',
            name: 'Name_Required',
            permission: 'Bypass_VR',
            permissionSet: 'Data_Load',
          },
        ]),
      ).toMatchObject({ permissionSet: 'Data_Load' });
    },
  );

  it.each([
    ['jane@acme.com', 'warning', ['Main_Email__c']],
    // Under .test in the source, it has no other form, and the target takes no account without it.
    ['jane@acme.test', 'blocking', undefined],
  ])(
    'tells from the describe of the target whether the run has a form left to try for %s, which it requires',
    async (address, severity, readsUnreachable) => {
      const run = reads();
      const email = field('Main_Email__c', { type: 'email', length: 80, nillable: false });
      vi.mocked(run.describeFields).mockImplementation(async (_org, object) =>
        object === 'Account' ? [...FIELDS.Account, email] : (FIELDS[object] ?? []),
      );
      vi.mocked(run.queryRecords).mockImplementation(async (org, soql) =>
        org === 'src' && /FROM Account\b/.test(soql)
          ? [{ Id: ACCOUNT_ID, Name: 'Acme', Main_Email__c: address }]
          : [],
      );
      const message = 'This address cannot be used';
      const errors = [{ statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION', message, fields: [] }];
      const rule = { objectApiName: 'Account', name: 'No_Invalid', message };

      const result = await new ForgeRehearser({
        reads: run,
        discoveryService: { personalFields: vi.fn(() => []) } as unknown as GraphDiscoveryService,
        composite: vi.fn<Composite>(async () => ({
          compositeResponse: [{ body: [{ success: false, errors }], httpStatusCode: 200 }, HALTED],
        })),
        apiPath: async () => '/services/data/v66.0',
        validationRules: async () => [{ ...rule, reads: ['Main_Email__c'] }],
      }).rehearse(GRAPH, CONFIG, { confirm: async () => {} });

      expect(result.gaps).toMatchObject([{ kind: 'rehearsal_refusal', severity }]);
      expect(result.gaps[0].detail?.['readsUnreachable']).toEqual(readsUnreachable);
    },
  );
});

describe('a rehearsal of contacts with their relations with accounts', () => {
  const RELATION = 'AccountContactRelation';
  const JANE = { Id: id('003', 1), LastName: 'Doe', AccountId: ACCOUNT_ID };
  const held: Record<string, FakeRow[]> = {
    Account: [{ Id: ACCOUNT_ID, Name: 'Acme' }],
    Contact: [JANE],
    [RELATION]: [
      {
        Id: id('07k', 1),
        AccountId: ACCOUNT_ID,
        ContactId: JANE.Id,
        Roles: 'Buyer',
        IsDirect: true,
      },
    ],
  };
  const lookup = (name: string, target: string): FieldInfo =>
    field(name, { isReference: true, referenceTo: [target], nillable: false });
  const fields: Record<string, FieldInfo[]> = {
    ...FIELDS,
    [RELATION]: [
      field('Id'),
      lookup('AccountId', 'Account'),
      lookup('ContactId', 'Contact'),
      field('Roles', { updateable: true }),
      field('IsDirect', { createable: false }),
    ],
  };
  const edge = (sourceObject: string, targetObject: string) => ({
    sourceObject,
    targetObject,
    relationshipName: `${sourceObject}Id`,
    type: 'lookup' as const,
  });

  /** A target that writes the relation of a contact with its account, and takes no second one. */
  const relating = () =>
    vi.fn<Composite>(async (_org, body) => {
      const sent = body.compositeRequest.slice(0, -1).map((sub) => {
        const { records = [] } = sub.body as { records?: Array<Record<string, unknown>> };
        return { sub, records };
      });
      const byRef = new Map<unknown, Record<string, unknown>>();
      for (const { sub, records } of sent) {
        records.forEach((r, n) => byRef.set(`@{${sub.referenceId}[${n}].id}`, r));
      }
      const stopped = sent.findIndex(({ records }) =>
        records.some(
          (row) =>
            (row['attributes'] as { type: string }).type === RELATION &&
            byRef.get(row['ContactId'])?.['AccountId'] === row['AccountId'],
        ),
      );
      const refusal = {
        statusCode: 'DUPLICATE_VALUE',
        message: 'This contact already has a relationship with this account.',
        fields: ['ContactId'],
      };
      return {
        compositeResponse: [
          ...sent.map(({ records }, at) =>
            at === stopped
              ? {
                  body: records.map(() => ({ success: false, errors: [refusal] })),
                  httpStatusCode: 200,
                }
              : HALTED,
          ),
          stopped === -1
            ? { body: [{ errorCode: 'NOT_FOUND', message: 'x' }], httpStatusCode: 404 }
            : HALTED,
        ],
      };
    });

  it('announces refused no relation the platform writes with its contact, which no run sends', async () => {
    const run = reads();
    vi.mocked(run.describeFields).mockImplementation(async (_org, name) => fields[name] ?? []);
    vi.mocked(run.queryRecords).mockImplementation(async (org, soql) =>
      org === 'src' ? selectRows(held, soql) : [],
    );
    const composite = relating();

    const result = await rehearser(run, composite).rehearse(
      {
        ...GRAPH,
        nodes: [node('Account', 0), node('Contact', 1), node(RELATION, 2)],
        edges: [edge('Account', 'Contact'), edge('Account', RELATION), edge('Contact', RELATION)],
      },
      CONFIG,
      { confirm: async () => {} },
    );

    expect(result.gaps).toEqual([]);
    // The account and its contact alone.
    expect(result).toMatchObject({
      rows: 2,
      judged: 2,
      passed: 2,
      writtenByThePlatform: [{ objectApiName: RELATION, rows: 1 }],
    });
  });
});

describe('a rehearsal of a record the target holds, whose refusal names none', () => {
  it('asks the target for it by its key, and links the row to it as a run does', async () => {
    const MODEL = 'ProductSellingModel';
    const terms = { SellingModelType: 'TermDefined', PricingTerm: 1, PricingTermUnit: 'Months' };
    const source = { Id: id('0jP', 1), Name: 'Monthly', ...terms };
    const run = reads();
    vi.mocked(run.describeFields).mockResolvedValue([
      field('Id'),
      field('Name'),
      ...Object.keys(terms).map((name) => field(name)),
    ]);
    const asked: string[] = [];
    vi.mocked(run.queryRecords).mockImplementation(async (org, soql) => {
      if (org === 'src') return new RegExp(`FROM ${MODEL}\\b`).test(soql) ? [source] : [];
      asked.push(soql);
      return soql.includes("SellingModelType = 'TermDefined'") ? [{ Id: id('0jP', 9) }] : [];
    });
    const refusal = {
      statusCode: 'DUPLICATE_VALUE',
      message: 'A product selling model already exists for this combination.',
      fields: [],
    };
    const composite = vi.fn<Composite>(async () => ({
      compositeResponse: [
        { body: [{ success: false, errors: [refusal] }], httpStatusCode: 200 },
        HALTED,
      ],
    }));

    const result = await rehearser(run, composite).rehearse(
      { ...GRAPH, nodes: [node(MODEL, 0)], edges: [] },
      { ...CONFIG, recordId: source.Id },
      { confirm: async () => {} },
    );

    expect(asked).toContain(
      `SELECT Id FROM ${MODEL} WHERE SellingModelType = 'TermDefined' AND PricingTerm = 1 ` +
        "AND PricingTermUnit = 'Months' LIMIT 2",
    );
    expect(result).toMatchObject({ rows: 1, judged: 1, linked: 1 });
    expect(result.gaps.map(({ severity }) => severity)).toEqual(['warning']);
  });
});

describe('a rehearsal of an opportunity under Team Selling and Splits', () => {
  const DEAL = id('006', 5);
  const SOURCE_OWNER = id('005', 1);
  const RUNNING_USER = id('005', 9);
  const OVERLAY = id('149', 2);
  const reference = (name: string, target: string): FieldInfo =>
    field(name, {
      isReference: true,
      referenceTo: [target],
      nillable: target === 'OpportunitySplitType',
    });
  const TEAM_FIELDS: Record<string, FieldInfo[]> = {
    Opportunity: [
      field('Id'),
      field('Name'),
      { ...reference('OwnerId', 'User'), defaultedOnCreate: true },
    ],
    OpportunityTeamMember: [
      field('Id'),
      reference('OpportunityId', 'Opportunity'),
      reference('UserId', 'User'),
      field('TeamMemberRole'),
    ],
    OpportunitySplit: [
      field('Id'),
      reference('OpportunityId', 'Opportunity'),
      reference('SplitOwnerId', 'User'),
      reference('SplitTypeId', 'OpportunitySplitType'),
      field('SplitPercentage'),
    ],
  };
  /** The deal of the real run: its owner's member, Revenue split at 100 % and Overlay split at 40 %. */
  const source: Record<string, FakeRow[]> = {
    Opportunity: [{ Id: DEAL, Name: 'Deal 05', OwnerId: SOURCE_OWNER }],
    OpportunityTeamMember: [
      {
        Id: id('00q', 1),
        OpportunityId: DEAL,
        UserId: SOURCE_OWNER,
        TeamMemberRole: 'Opportunity Owner',
      },
    ],
    OpportunitySplit: [
      {
        Id: id('049', 1),
        OpportunityId: DEAL,
        SplitOwnerId: SOURCE_OWNER,
        SplitTypeId: id('149', 11),
        SplitPercentage: '100',
      },
      {
        Id: id('049', 2),
        OpportunityId: DEAL,
        SplitOwnerId: SOURCE_OWNER,
        SplitTypeId: id('149', 12),
        SplitPercentage: '40',
      },
    ],
    OpportunitySplitType: [
      { Id: id('149', 11), DeveloperName: 'Revenue' },
      { Id: id('149', 12), DeveloperName: 'Overlay' },
    ],
  };
  const PREFIXES: Record<string, string> = {
    Opportunity: '006',
    OpportunityTeamMember: '00q',
    OpportunitySplit: '049',
  };
  const graph: ForgeGraph = {
    nodes: [node('Opportunity', 0), node('OpportunitySplit', 1), node('OpportunityTeamMember', 1)],
    edges: ['OpportunitySplit', 'OpportunityTeamMember'].map((child) => ({
      sourceObject: 'Opportunity',
      targetObject: child,
      relationshipName: `OpportunityTo${child}`,
      type: 'lookup' as const,
      required: true,
    })),
    totalRecords: 4,
    estimatedSizeMB: 0,
    estimatedDurationSeconds: 0,
  };

  it("sends the owner's Overlay split under the user the run writes to the target as, asked of the target", async () => {
    const target = new TeamSellingOrg({
      runningUser: RUNNING_USER,
      splitTypes: [
        { Id: id('149', 1), DeveloperName: 'Revenue', IsTotalValidated: true },
        { Id: OVERLAY, DeveloperName: 'Overlay', IsTotalValidated: false },
      ],
    });
    const run: ForgeExecutorDeps = {
      ...reads(),
      describeFields: vi.fn(async (_org: string, object: string) => TEAM_FIELDS[object] ?? []),
      queryRecords: vi.fn(async (org: string, soql: string) => {
        if (org === 'src') return selectRows(source, soql);
        return /\bFROM (Opportunity\w*|User)\b/.test(soql) ? target.query(soql) : [];
      }),
      describeObject: vi.fn(async (_org: string, object: string) => ({
        keyPrefix: PREFIXES[object] ?? null,
        recordTypes: [],
      })),
    };
    const runningUser = vi.fn(async () => RUNNING_USER);
    const composite = everyRowPasses();

    const result = await new ForgeRehearser({
      reads: run,
      discoveryService: { personalFields: vi.fn(() => []) } as unknown as GraphDiscoveryService,
      composite,
      apiPath: async () => '/services/data/v66.0',
      runningUser,
    }).rehearse(graph, { ...CONFIG, recordId: DEAL }, { confirm: async () => {} });

    expect(runningUser).toHaveBeenCalledWith('tgt');
    expect(result).toMatchObject({ rows: 2, judged: 2, passed: 2 });
    const records = composite.mock.calls[0][1].compositeRequest
      .slice(0, -1)
      .flatMap((sub) => (sub.body as { records: Array<Record<string, unknown>> }).records);
    expect(records[1]).toEqual({
      attributes: { type: 'OpportunitySplit' },
      OpportunityId: '@{rows0[0].id}',
      SplitOwnerId: RUNNING_USER,
      SplitTypeId: OVERLAY,
      SplitPercentage: '40',
    });
    // Rehearsed, never written.
    expect(target.tables['Opportunity']).toEqual([]);
  });
});

describe("what a rehearsal reads of the target's record types", () => {
  it('names each by its RecordType row, read once, as a run names them', async () => {
    // The describe names a package's record type by its DeveloperName alone,
    // as it names the org's own of the same name.
    const OWN = id('012', 1);
    const PACKAGED = id('012', 2);
    const queryRecords = vi.fn(async () => [
      { Id: OWN, DeveloperName: 'Retail', NamespacePrefix: null },
      { Id: PACKAGED, DeveloperName: 'Retail', NamespacePrefix: 'ns' },
    ]);
    const typed = (recordTypeId: string, master = false) => ({
      recordTypeId,
      developerName: master ? 'Master' : 'Retail',
      name: 'Retail',
      available: true,
      active: true,
      master,
      defaultRecordTypeMapping: false,
    });
    const describeObject = vi.fn(async (_org: string, object: string) => ({
      keyPrefix: '001',
      recordTypes:
        object === 'Account' ? [typed(OWN), typed(PACKAGED)] : [typed(id('012', 3), true)],
    }));
    const read = targetRecordTypesOf({ describeObject, queryRecords }, 'tgt');

    const types = await read('Account');
    await read('Account');
    await read('Case');

    expect(types?.map((type) => [type.developerName, type.namespacePrefix])).toEqual([
      ['Retail', null],
      ['ns__Retail', 'ns'],
    ]);
    // Once a rehearsal, and never for an object with no record type of its own.
    expect(queryRecords).toHaveBeenCalledTimes(1);
  });
});

import { describe, it, expect, vi, beforeEach, afterEach, onTestFinished } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { BaseMessage, FrozenProjectConfig, FrozenStatusInfo } from '@sandforge/shared';

import {
  FrozenDatasetAnonymizer,
  writeSelectionToSas,
  type FrozenDataset,
} from '../../modules/frozendataset/index.js';
import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { FrozenDatasetHandler } from './FrozenDatasetHandler.js';
import type { HandlerDeps, InboundRequest } from './HandlerTypes.js';
import { noFieldClassified } from '../../test/noFieldClassified.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

function buildMsg(type: string, payload?: unknown): InboundRequest {
  return inboundRequest({
    id: `test-${type}-${Date.now()}`,
    type,
    timestamp: Date.now(),
    ...(payload !== undefined ? { payload } : {}),
  } as BaseMessage);
}

function createMockDeps(config: FrozenProjectConfig): HandlerDeps {
  let idCounter = 0;
  const store = new Map<string, unknown>([['frozen:config', config]]);
  return {
    log: vi.fn(),
    broker: { postToWebview: vi.fn() } as unknown as HandlerDeps['broker'],
    stateSync: {} as HandlerDeps['stateSync'],
    orgManager: { getOrg: vi.fn() } as unknown as HandlerDeps['orgManager'],
    orgRegistry: {} as unknown as HandlerDeps['orgRegistry'],
    configStore: {
      get: vi.fn((key: string) => store.get(key)),
      set: vi.fn((key: string, value: unknown) => {
        store.set(key, value);
      }),
    } as unknown as HandlerDeps['configStore'],
    secretVault: {} as unknown as HandlerDeps['secretVault'],
    authProvider: {} as unknown as HandlerDeps['authProvider'],
    sfdxBridge: {} as unknown as HandlerDeps['sfdxBridge'],
    nextId: () => String(++idCounter),
  };
}

function posted(
  deps: HandlerDeps,
  type: string,
): Array<BaseMessage & { payload: Record<string, unknown> }> {
  const mock = deps.broker.postToWebview as unknown as { mock: { calls: unknown[][] } };
  return mock.mock.calls
    .map((c) => c[0] as BaseMessage & { payload: Record<string, unknown> })
    .filter((m) => m.type === type);
}

const OPPORTUNITY_ID = '006000000000002AAA';

/**
 * An org of one opportunity and its line, whose describe and classification
 * the draft reads: an amount and a close date, a free-text description, and a
 * reference code with a neutral name that an admin classified (`GDPR`, or,
 * `amountClassified`, the amount too).
 */
function fakeOrg(
  classifiedAmount = false,
  opportunity: { fields?: Record<string, unknown>; nameLength?: number } = {},
): { conn: unknown; tooling: string[]; soqls: string[] } {
  const created = '2026-01-01T00:00:00.000Z';
  const rows: Record<string, Array<Record<string, unknown>>> = {
    Opportunity: [
      {
        Id: OPPORTUNITY_ID,
        Name: 'Renewal 2027',
        StageName: 'Won',
        Amount: 1200,
        CloseDate: '2026-01-15',
        Description: 'Write to buyer@customer.example.com before the renewal',
        Reference_Code__c: 'RC-0042',
        CreatedDate: created,
        ...opportunity.fields,
      },
    ],
    OpportunityLineItem: [
      {
        Id: '00k000000000001AAA',
        OpportunityId: OPPORTUNITY_ID,
        Quantity: 2,
        CreatedDate: created,
      },
    ],
  };
  const describes: Record<string, unknown> = {
    Opportunity: {
      name: 'Opportunity',
      fields: [
        { name: 'Id', type: 'id', nillable: false, createable: false },
        {
          name: 'Name',
          type: 'string',
          nillable: false,
          ...(opportunity.nameLength !== undefined ? { length: opportunity.nameLength } : {}),
        },
        { name: 'StageName', type: 'picklist', nillable: false, restrictedPicklist: true },
        { name: 'Amount', type: 'currency', nillable: true },
        { name: 'CloseDate', type: 'date', nillable: false },
        { name: 'Description', type: 'textarea', nillable: true },
        { name: 'Reference_Code__c', type: 'string', label: 'Reference code', nillable: true },
        { name: 'CreatedDate', type: 'datetime', nillable: false, createable: false },
      ],
      childRelationships: [
        {
          childSObject: 'OpportunityLineItem',
          field: 'OpportunityId',
          relationshipName: 'OpportunityLineItems',
          cascadeDelete: true,
        },
      ],
    },
    OpportunityLineItem: {
      name: 'OpportunityLineItem',
      fields: [
        { name: 'Id', type: 'id', nillable: false, createable: false },
        {
          name: 'OpportunityId',
          type: 'reference',
          referenceTo: ['Opportunity'],
          relationshipName: 'Opportunity',
          nillable: false,
          cascadeDelete: true,
        },
        { name: 'Quantity', type: 'double', nillable: false },
        { name: 'CreatedDate', type: 'datetime', nillable: false, createable: false },
      ],
      childRelationships: [],
    },
  };
  const soqls: string[] = [];
  const tooling: string[] = [];
  const answer = (records: Array<Record<string, unknown>>, totalSize = records.length) => ({
    records,
    done: true,
    totalSize,
  });
  const classified = [
    { name: 'Reference_Code__c', group: 'GDPR' },
    ...(classifiedAmount ? [{ name: 'Amount', group: 'PII' }] : []),
  ];
  const conn = {
    describeGlobal: async () => ({
      sobjects: [
        { name: 'Opportunity', keyPrefix: '006' },
        { name: 'OpportunityLineItem', keyPrefix: '00k' },
      ],
    }),
    describe: async (name: string) => describes[name],
    queryMore: async () => answer([]),
    query: async (soql: string) => {
      soqls.push(soql);
      const count = /^SELECT COUNT\(\) FROM (\w+)/.exec(soql);
      if (count) return answer([], (rows[count[1]] ?? []).length);
      if (soql.includes('Id = NULL') || soql.includes('FROM RecordType')) return answer([]);
      const table = rows[/FROM (\w+)/.exec(soql)?.[1] ?? ''] ?? [];
      const inClauses = [...soql.matchAll(/(\w+) IN \(([^)]*)\)/g)].map((m) => ({
        field: m[1],
        values: m[2].split(',').map((v) => v.trim().replace(/^'|'$/g, '')),
      }));
      return answer(
        table.filter((r) => inClauses.every((c) => c.values.includes(String(r[c.field])))),
      );
    },
    tooling: {
      query: async (soql: string) => {
        tooling.push(soql);
        return {
          done: true,
          records: [
            ...noFieldClassified(soql).records,
            ...classified
              .filter(() => soql.includes("'Opportunity'"))
              .map((c) => ({
                EntityDefinition: { QualifiedApiName: 'Opportunity' },
                QualifiedApiName: c.name,
                ComplianceGroup: c.group,
                SecurityClassification: null,
              })),
          ],
        };
      },
      queryMore: async () => ({ done: true, records: [] }),
    },
  };
  return { conn, tooling, soqls };
}

describe('FrozenDatasetHandler — rules drafted from the org', () => {
  let deps: HandlerDeps;
  let handler: FrozenDatasetHandler;
  const tmpDirs: string[] = [];

  /** A configuration in a sas of its own, with a selection of the opportunity when asked. */
  async function configured(selected = true): Promise<FrozenProjectConfig> {
    const sasDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-frozen-rules-'));
    tmpDirs.push(sasDir);
    const config: FrozenProjectConfig = {
      rootObject: 'Opportunity',
      axes: [
        {
          name: 'stage',
          label: 'Stage',
          filterField: 'StageName',
          valuesSoql: 'SELECT StageName axisValue FROM Opportunity GROUP BY StageName',
        },
      ],
      edgeCases: [],
      sasDir,
    };
    if (selected) {
      await writeSelectionToSas(sasDir, {
        roots: [
          {
            rootRecordId: OPPORTUNITY_ID,
            combinationKey: 'stage=Won',
            axisValues: { stage: 'Won' },
          },
        ],
        uncovered: [],
        volumetry: { measured: { Opportunity: 1 }, total: 1, budgetMax: 2500 },
        selectedAt: '2026-09-01T08:00:00.000Z',
      });
    }
    deps = createMockDeps(config);
    handler = new FrozenDatasetHandler(deps);
    return config;
  }

  const rulesOf = (config: FrozenProjectConfig) =>
    JSON.parse(fs.readFileSync(path.join(config.sasDir as string, 'rules.json'), 'utf8')) as {
      rulesVersion: string;
      rules: Record<string, Record<string, unknown>>;
    };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  it("writes a rule for each field the load writes of the selection's objects, from the org's classification and the fields' types", async () => {
    const { conn, tooling, soqls } = fakeOrg();
    vi.mocked(getJsforceConnection).mockResolvedValue(conn as never);
    const config = await configured();
    const rulesPath = path.join(config.sasDir as string, 'rules.json');

    await handler.handle(buildMsg('frozen:rules:draft', { sourceOrgId: 'org-1' }));

    expect(posted(deps, 'frozen:rules:draft:error')).toEqual([]);
    expect(posted(deps, 'frozen:rules:draft:response')[0].payload).toEqual({
      rulesPath,
      rulesVersion: '1.0.0',
      created: true,
      objects: 2,
      addedByBasis: { classification: 1, text: 2, value: 3 },
      proposedKeep: ['Opportunity.Amount', 'Opportunity.CloseDate', 'OpportunityLineItem.Quantity'],
      alreadyRuled: 0,
      keptButPersonal: [],
      unread: [],
      toolingRequests: 1,
    });
    expect(rulesOf(config).rules).toEqual({
      'Opportunity.Amount': { generator: 'clear', proposed: 'keep', basis: 'value' },
      'Opportunity.CloseDate': { generator: 'clear', proposed: 'keep', basis: 'value' },
      'Opportunity.Description': { generator: 'redact', basis: 'text' },
      'Opportunity.Name': { generator: 'redact', basis: 'text' },
      'Opportunity.Reference_Code__c': { generator: 'clear', basis: 'classification' },
      'OpportunityLineItem.Quantity': { generator: 'clear', proposed: 'keep', basis: 'value' },
    });
    // The org's classification, in one statement for both objects; no record read.
    expect(tooling).toHaveLength(1);
    expect(soqls.filter((q) => /^SELECT (?!COUNT)/.test(q))).toEqual([]);
  });

  it('lists the rules by object in the status, with how many keeps wait for approval', async () => {
    const { conn } = fakeOrg();
    vi.mocked(getJsforceConnection).mockResolvedValue(conn as never);
    await configured();

    await handler.handle(buildMsg('frozen:rules:draft', { sourceOrgId: 'org-1' }));
    await handler.handle(buildMsg('frozen:status'));

    const rules = (posted(deps, 'frozen:status:response')[0].payload.status as FrozenStatusInfo)
      .rules;
    expect(rules).toMatchObject({ found: true, ruleCount: 6, pendingKeep: 3 });
    expect(rules?.review?.map((o) => o.objectApiName)).toEqual([
      'Opportunity',
      'OpportunityLineItem',
    ]);
    expect(rules?.review?.[0].rules[0]).toEqual({
      field: 'Amount',
      generator: 'clear',
      status: 'proposed',
      basis: 'value',
    });
  });

  // A rules file kept in the workspace, beside the project it rules.
  it.skipIf(process.platform === 'win32')(
    'drafts into a rules file outside the sas, its folder made as the umask makes one',
    async () => {
      const { conn } = fakeOrg();
      vi.mocked(getJsforceConnection).mockResolvedValue(conn as never);
      const config = await configured();
      const project = fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-frozen-project-'));
      tmpDirs.push(project);
      const reference = path.join(project, 'reference');
      fs.mkdirSync(reference);
      const rulesPath = path.join(project, 'rules', 'pseudonyms.json');
      deps = createMockDeps({ ...config, rulesFilePath: rulesPath });
      handler = new FrozenDatasetHandler(deps);

      await handler.handle(buildMsg('frozen:rules:draft', { sourceOrgId: 'org-1' }));

      expect(posted(deps, 'frozen:rules:draft:error')).toEqual([]);
      expect(fs.existsSync(rulesPath)).toBe(true);
      const modeOf = (target: string): number => fs.statSync(target).mode & 0o777;
      expect(modeOf(path.join(project, 'rules'))).toBe(modeOf(reference));
    },
  );

  it('refuses to draft before a selection, and writes nothing', async () => {
    const { conn } = fakeOrg();
    vi.mocked(getJsforceConnection).mockResolvedValue(conn as never);
    const config = await configured(false);

    await handler.handle(buildMsg('frozen:rules:draft', { sourceOrgId: 'org-1' }));

    expect(posted(deps, 'frozen:rules:draft:error').map((m) => m.payload.code)).toEqual([
      'SELECTION_MISSING',
    ]);
    expect(fs.existsSync(path.join(config.sasDir as string, 'rules.json'))).toBe(false);
  });

  it('refuses to draft over a file that is no rules file, and leaves it as it was', async () => {
    const { conn } = fakeOrg();
    vi.mocked(getJsforceConnection).mockResolvedValue(conn as never);
    const config = await configured();
    const rulesPath = path.join(config.sasDir as string, 'rules.json');
    fs.writeFileSync(rulesPath, '{ "rules": {} }');

    await handler.handle(buildMsg('frozen:rules:draft', { sourceOrgId: 'org-1' }));

    expect(posted(deps, 'frozen:rules:draft:error').map((m) => m.payload.code)).toEqual([
      'RULES_INVALID',
    ]);
    expect(fs.readFileSync(rulesPath, 'utf8')).toBe('{ "rules": {} }');
  });

  it('approves the proposed keeps with who and when, and the extraction keeps their values', async () => {
    vi.stubEnv('SANDFORGE_FROZEN_SALT', 'test-salt');
    const real = FrozenDatasetAnonymizer.prototype.anonymizing;
    let frozen: FrozenDataset | undefined;
    const anonymize = vi
      .spyOn(FrozenDatasetAnonymizer.prototype, 'anonymizing')
      .mockImplementation(function* (this: FrozenDatasetAnonymizer, options) {
        frozen = yield* real.call(this, options);
        return frozen;
      });
    onTestFinished(() => anonymize.mockRestore());
    const { conn } = fakeOrg();
    vi.mocked(getJsforceConnection).mockResolvedValue(conn as never);
    const config = await configured();
    await handler.handle(buildMsg('frozen:rules:draft', { sourceOrgId: 'org-1' }));

    // Before the approval, the extraction clears what was only proposed, and says so.
    await handler.handle(buildMsg('frozen:extract', { sourceOrgId: 'org-1' }));
    const before = posted(deps, 'frozen:extract:response')[0].payload.manifest as {
      coverage: { proposedKeepsCleared?: string[]; requiredLeftEmpty?: string[] };
    };
    expect(before.coverage.proposedKeepsCleared).toEqual([
      'Opportunity.Amount',
      'Opportunity.CloseDate',
      'OpportunityLineItem.Quantity',
    ]);
    const opportunity = () => frozen?.objects.find((o) => o.objectApiName === 'Opportunity');
    expect(opportunity()?.records[0].fields.Amount).toBe('');

    await handler.handle(
      buildMsg('frozen:rules:approve', {
        sourceOrgId: 'org-1',
        fields: ['Opportunity.Amount', 'Opportunity.CloseDate'],
        approvedBy: 'reviewer',
      }),
    );

    expect(posted(deps, 'frozen:rules:approve:error')).toEqual([]);
    const approval = posted(deps, 'frozen:rules:approve:response')[0].payload;
    expect(approval).toMatchObject({
      rulesVersion: '1.1.0',
      approvedBy: 'reviewer',
      approved: ['Opportunity.Amount', 'Opportunity.CloseDate'],
      personal: [],
      unread: [],
    });
    expect(rulesOf(config).rules['Opportunity.Amount']).toEqual({
      generator: 'keep',
      approved: true,
      approvedBy: 'reviewer',
      approvedAt: approval.approvedAt,
      basis: 'value',
    });

    await handler.handle(buildMsg('frozen:extract', { sourceOrgId: 'org-1' }));

    expect(posted(deps, 'frozen:control:result')[1].payload.report).toMatchObject({ passed: true });
    const after = posted(deps, 'frozen:extract:response')[1].payload.manifest as {
      rulesVersion: string;
      coverage: { proposedKeepsCleared?: string[] };
    };
    expect(after.rulesVersion).toBe('1.1.0');
    expect(after.coverage.proposedKeepsCleared).toEqual(['OpportunityLineItem.Quantity']);
    const fields = opportunity()?.records[0].fields ?? {};
    expect(fields.Amount).toBe(1200);
    expect(fields.CloseDate).toBe('2026-01-15');
    expect(fields.Reference_Code__c).toBe('');
    // The description kept, the address it holds replaced.
    expect(String(fields.Description)).toMatch(
      /^Write to user-[0-9a-f]{8}@example\.invalid before the renewal$/,
    );
  });

  it("extracts a redacted text within its field's length as the describe gives it, the classified value and the record id it repeats taken out", async () => {
    vi.stubEnv('SANDFORGE_FROZEN_SALT', 'test-salt');
    const real = FrozenDatasetAnonymizer.prototype.anonymizing;
    let frozen: FrozenDataset | undefined;
    const anonymize = vi
      .spyOn(FrozenDatasetAnonymizer.prototype, 'anonymizing')
      .mockImplementation(function* (this: FrozenDatasetAnonymizer, options) {
        frozen = yield* real.call(this, options);
        return frozen;
      });
    onTestFinished(() => anonymize.mockRestore());
    const { conn } = fakeOrg(false, {
      fields: {
        Name: 'Call jo@ab.fr',
        Description: `Code RC-0042, duplicate of ${OPPORTUNITY_ID}`,
      },
      nameLength: 20,
    });
    vi.mocked(getJsforceConnection).mockResolvedValue(conn as never);
    await configured();
    await handler.handle(buildMsg('frozen:rules:draft', { sourceOrgId: 'org-1' }));

    await handler.handle(buildMsg('frozen:extract', { sourceOrgId: 'org-1' }));

    expect(posted(deps, 'frozen:extract:error')).toEqual([]);
    expect(posted(deps, 'frozen:control:result')[0].payload.report).toMatchObject({ passed: true });
    const fields =
      frozen?.objects.find((o) => o.objectApiName === 'Opportunity')?.records[0].fields ?? {};
    // The address redact writes is longer than the one it replaces: the
    // name, held to its twenty characters, leaves it out whole.
    expect(fields.Name).toBe('Call');
    expect(fields.Reference_Code__c).toBe('');
    expect(fields.Description).toBe('Code [REDACTED], duplicate of [RECORD ID]');
  });

  it('approves none the org classifies since the draft, and leaves it proposed', async () => {
    vi.mocked(getJsforceConnection).mockResolvedValue(fakeOrg().conn as never);
    const config = await configured();
    await handler.handle(buildMsg('frozen:rules:draft', { sourceOrgId: 'org-1' }));
    // An admin classified the amount since.
    vi.mocked(getJsforceConnection).mockResolvedValue(fakeOrg(true).conn as never);
    handler.forgetOrg('org-1');

    await handler.handle(buildMsg('frozen:rules:approve', { sourceOrgId: 'org-1' }));

    const approval = posted(deps, 'frozen:rules:approve:response')[0].payload;
    expect(approval).toMatchObject({
      approved: ['Opportunity.CloseDate', 'OpportunityLineItem.Quantity'],
      personal: ['Opportunity.Amount'],
    });
    expect(typeof approval.approvedBy).toBe('string');
    expect(rulesOf(config).rules['Opportunity.Amount']).toEqual({
      generator: 'clear',
      proposed: 'keep',
      basis: 'value',
    });
  });

  it('approves nothing without a rules file, and says where it looked', async () => {
    vi.mocked(getJsforceConnection).mockResolvedValue(fakeOrg().conn as never);
    const config = await configured();

    await handler.handle(buildMsg('frozen:rules:approve', { sourceOrgId: 'org-1' }));

    expect(posted(deps, 'frozen:rules:approve:error').map((m) => m.payload)).toEqual([
      expect.objectContaining({
        code: 'RULES_MISSING',
        rulesPath: path.join(config.sasDir as string, 'rules.json'),
      }),
    ]);
  });
});

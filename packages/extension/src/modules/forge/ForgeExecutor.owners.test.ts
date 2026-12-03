import { describe, it, expect, vi } from 'vitest';
import type { ForgeGraph, ForgeGraphEdge, ForgeGraphNode } from '@sandforge/shared';
import { ForgeExecutor } from './ForgeExecutor.js';
import type { ExecuteOptions, FieldInfo, ForgeExecutorDeps } from './ForgeExecutor.js';
import { selectRows, type FakeRow } from '../../test/fakeSoql.js';
import { TeamSellingOrg } from '../../test/teamSellingOrg.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * Whose the records of a clone of a record go in as (`owners`). By default the
 * clone sends no owner, and the target gives each record the user the run
 * writes as, as it always did. Under `same`, an owner the target holds as the
 * same active user — by Id, or by username — or as a queue of the same
 * developer name taking the object goes with the record; a team member goes
 * for the same user; any other lookup at a user goes for the same user, or
 * empty. The run says what became of the owners, by record and with why.
 */

const idField: FieldInfo = { name: 'Id', queryable: true, createable: false, isReference: false };
const text = (name: string): FieldInfo => ({
  name,
  queryable: true,
  createable: true,
  updateable: true,
  isReference: false,
});
const lookup = (
  name: string,
  target: string | string[],
  { required = false, updateable = true }: { required?: boolean; updateable?: boolean } = {},
): FieldInfo => ({
  name,
  queryable: true,
  createable: true,
  updateable,
  isReference: true,
  referenceTo: Array.isArray(target) ? target : [target],
  nillable: !required,
});

const FIELDS: Record<string, FieldInfo[]> = {
  Account: [idField, text('Name')],
  Opportunity: [
    idField,
    text('Name'),
    text('StageName'),
    lookup('AccountId', 'Account'),
    lookup('Approver__c', 'User'),
    { ...lookup('OwnerId', 'User', { required: true }), defaultedOnCreate: true },
  ],
  OpportunityTeamMember: [
    idField,
    lookup('OpportunityId', 'Opportunity', { required: true, updateable: false }),
    lookup('UserId', 'User', { required: true, updateable: false }),
    text('TeamMemberRole'),
  ],
  Case: [
    idField,
    text('Subject'),
    { ...lookup('OwnerId', ['Group', 'User'], { required: true }), defaultedOnCreate: true },
  ],
};

const SOURCE_OWNER = '005SRC000000001AAA';
const SOURCE_REP = '005SRC000000002AAA';
const SOURCE_APPROVER = '005SRC000000003AAA';
const TARGET_REP = '005TGT000000002AAA';
const RUNNING_USER = '005TGT000000001AAA';
const ACCOUNT = '001SRC000000001AAA';
const DEAL = '006SRC000000005AAA';

/** The deal, its owner's member and a rep's, and the users of the source. */
function sourceRows(): Record<string, FakeRow[]> {
  return {
    Account: [{ Id: ACCOUNT, Name: 'Customer' }],
    Opportunity: [
      {
        Id: DEAL,
        Name: 'Deal 05',
        StageName: 'Prospecting',
        AccountId: ACCOUNT,
        Approver__c: SOURCE_APPROVER,
        OwnerId: SOURCE_OWNER,
      },
    ],
    OpportunityTeamMember: [
      {
        Id: '00qSRC000000001AAA',
        OpportunityId: DEAL,
        UserId: SOURCE_OWNER,
        TeamMemberRole: 'Opportunity Owner',
      },
      {
        Id: '00qSRC000000002AAA',
        OpportunityId: DEAL,
        UserId: SOURCE_REP,
        TeamMemberRole: 'Sales Rep',
      },
    ],
    OpportunitySplitType: [],
    User: [
      { Id: SOURCE_OWNER, Username: 'owner@example.com' },
      { Id: SOURCE_REP, Username: 'rep@example.com' },
      { Id: SOURCE_APPROVER, Username: 'approver@example.com' },
    ],
  };
}

function node(objectApiName: string, level: number): ForgeGraphNode {
  return {
    objectApiName,
    recordCount: 1,
    fieldCount: 4,
    status: 'idle',
    progress: 0,
    included: true,
    piiFields: [],
    anonymizeFields: [],
    level,
    successCount: 0,
    failureCount: 0,
    errors: [],
    createableFieldCount: 3,
    estimatedSizeMB: 0,
    estimatedApiCalls: 1,
    batchStrategy: 'rest',
  };
}

const edge = (parent: string, child: string, required = false): ForgeGraphEdge => ({
  sourceObject: parent,
  targetObject: child,
  relationshipName: `${parent}To${child}`,
  type: 'lookup',
  ...(required ? { required: true } : {}),
});

function dealGraph(): ForgeGraph {
  return {
    nodes: [node('Opportunity', 0), node('Account', 1), node('OpportunityTeamMember', 1)],
    edges: [edge('Account', 'Opportunity'), edge('Opportunity', 'OpportunityTeamMember', true)],
    totalRecords: 0,
    estimatedSizeMB: 0,
    estimatedDurationSeconds: 0,
  };
}

const ROOTED_AT_THE_DEAL = { rootRecordId: DEAL, rootObjectApiName: 'Opportunity' };

/** The objects the target answers statements on. */
const TARGET_READS = /\bFROM (Opportunity|OpportunityTeamMember|OpportunitySplitType|User)\b/;

/**
 * The source above, and a target with Team Selling on that holds the deal's
 * owner under the same Id — two sandboxes of one production — and the rep
 * under the same username but another Id, made apart in each.
 */
function dealOrgs() {
  const target = new TeamSellingOrg({ runningUser: RUNNING_USER, splitTypes: [] });
  target.tables['User'] = [
    { Id: RUNNING_USER, Username: 'me@example.com', IsActive: true, UserType: 'Standard' },
    { Id: SOURCE_OWNER, Username: 'owner@example.com', IsActive: true, UserType: 'Standard' },
    { Id: TARGET_REP, Username: 'rep@example.com', IsActive: true, UserType: 'Standard' },
  ];
  const tables = sourceRows();
  const asked: string[] = [];
  const deps = {
    describeFields: vi.fn(async (_org: string, object: string) => FIELDS[object] ?? [idField]),
    queryRecords: vi.fn(async (org: string, soql: string) => {
      if (org === 'src') return selectRows(tables, soql);
      asked.push(soql);
      return TARGET_READS.test(soql) ? target.query(soql) : [];
    }),
    insertRecords: vi.fn(async (_org: string, object: string, rows: Record<string, unknown>[]) =>
      target.insert(object, rows),
    ),
    updateRecords: vi.fn(async (_org: string, _object: string, rows: Record<string, unknown>[]) =>
      rows.map((row) => ({ id: String(row['Id']), success: true, errors: [] })),
    ),
    runningUser: async () => RUNNING_USER,
  } satisfies ForgeExecutorDeps;
  return { deps, target, asked };
}

async function cloneTheDeal(options: ExecuteOptions = {}) {
  const { deps, target, asked } = dealOrgs();
  const summary = await new ForgeExecutor(deps).execute(
    dealGraph(),
    'src',
    'tgt',
    () => undefined,
    {
      ...ROOTED_AT_THE_DEAL,
      ...options,
    },
  );
  return { summary, target, asked };
}

describe('ForgeExecutor, whose the records of a clone of a record go in as', () => {
  it('gives the records the user the run writes as by default, and says so, reading no username', async () => {
    const { summary, target, asked } = await cloneTheDeal();

    expect(target.sent['Opportunity']?.[0]).not.toHaveProperty('OwnerId');
    expect(target.sent['Opportunity']?.[0]).not.toHaveProperty('Approver__c');
    expect(target.tables['Opportunity'][0]['OwnerId']).toBe(RUNNING_USER);
    expect(summary.owners).toEqual({
      choice: 'me',
      kept: 0,
      byUsername: 0,
      toRunningUser: 1,
      reasons: { notInTarget: 0, inactive: 0, queueMissing: 0 },
    });
    expect(asked.some((soql) => soql.includes('Username IN'))).toBe(false);
  });

  it('keeps under same the owner the target holds, the rep it holds by username, and leaves the approver it lacks empty', async () => {
    const { summary, target } = await cloneTheDeal({ owners: 'same' });

    const [deal] = target.sent['Opportunity'] ?? [];
    expect(deal['OwnerId']).toBe(SOURCE_OWNER);
    expect(deal).not.toHaveProperty('Approver__c');
    // The owner's member is the platform's, written with the deal; the rep's
    // goes for the rep of the target, found under the same username.
    expect(target.sent['OpportunityTeamMember']?.map((row) => row['UserId'])).toEqual([TARGET_REP]);
    expect(summary.errors).toEqual([]);
    expect(summary.owners).toEqual({
      choice: 'same',
      kept: 1,
      byUsername: 0,
      toRunningUser: 0,
      reasons: { notInTarget: 0, inactive: 0, queueMissing: 0 },
      userLookups: { kept: 0, leftEmpty: 1 },
    });
  });

  it('puts an owner mapping first under same', async () => {
    const { target } = await cloneTheDeal({
      owners: 'same',
      ownerMappings: { [SOURCE_OWNER]: TARGET_REP },
    });

    expect(target.sent['Opportunity']?.[0]['OwnerId']).toBe(TARGET_REP);
  });

  it('counts the same in a dry run, which writes nothing', async () => {
    const { deps } = dealOrgs();
    const summary = await new ForgeExecutor(deps).execute(
      dealGraph(),
      'src',
      'tgt',
      () => undefined,
      {
        ...ROOTED_AT_THE_DEAL,
        owners: 'same',
        dryRun: true,
      },
    );

    expect(deps.insertRecords).not.toHaveBeenCalled();
    expect(summary.owners).toMatchObject({ choice: 'same', kept: 1, toRunningUser: 0 });
  });
});

describe('ForgeExecutor, a case owned by a queue', () => {
  const SOURCE_QUEUE = '00GSRC000000001AAA';
  const TARGET_QUEUE = '00GTGT000000001AAA';
  const CASE = '500SRC000000001AAA';

  /** A source whose case a queue owns, and a target holding a queue of that name, taking cases or not. */
  async function cloneTheCase(options: ExecuteOptions, takes: string[]) {
    const tables: Record<string, FakeRow[]> = {
      Case: [{ Id: CASE, Subject: 'Printer', OwnerId: SOURCE_QUEUE }],
      Group: [{ Id: SOURCE_QUEUE, DeveloperName: 'Support' }],
    };
    const sent: Record<string, unknown>[] = [];
    const deps = {
      describeFields: vi.fn(async (_org: string, object: string) => FIELDS[object] ?? [idField]),
      queryRecords: vi.fn(async (org: string, soql: string) => {
        if (org === 'src') return selectRows(tables, soql);
        if (soql.includes('FROM QueueSobject')) {
          return takes.map((object) => ({ QueueId: TARGET_QUEUE, SobjectType: object }));
        }
        if (soql.includes("FROM Group WHERE Type = 'Queue'")) {
          return [{ Id: TARGET_QUEUE, DeveloperName: 'Support' }];
        }
        return [];
      }),
      insertRecords: vi.fn(async (_org: string, _object: string, rows: Record<string, unknown>[]) =>
        rows.map((row, at) => {
          sent.push(row);
          return { id: `500TGT00000000${at}AAA`, success: true, errors: [] };
        }),
      ),
      updateRecords: vi.fn(async () => []),
    } satisfies ForgeExecutorDeps;
    const graph: ForgeGraph = {
      nodes: [node('Case', 0)],
      edges: [],
      totalRecords: 0,
      estimatedSizeMB: 0,
      estimatedDurationSeconds: 0,
    };
    const summary = await new ForgeExecutor(deps).execute(graph, 'src', 'tgt', () => undefined, {
      rootRecordId: CASE,
      rootObjectApiName: 'Case',
      ...options,
    });
    return { summary, sent };
  }

  it('gives the case to the queue of the same name under same', async () => {
    const { summary, sent } = await cloneTheCase({ owners: 'same' }, ['Case']);

    expect(sent[0]['OwnerId']).toBe(TARGET_QUEUE);
    expect(summary.owners).toMatchObject({ kept: 1, toRunningUser: 0 });
  });

  it('says the queue is missing when the one of that name does not take cases', async () => {
    const { summary, sent } = await cloneTheCase({ owners: 'same' }, ['Lead']);

    expect(sent[0]).not.toHaveProperty('OwnerId');
    expect(summary.owners).toMatchObject({
      kept: 0,
      toRunningUser: 1,
      reasons: { notInTarget: 0, inactive: 0, queueMissing: 1 },
    });
  });
});

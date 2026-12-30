import { describe, it, expect, vi } from 'vitest';
import type { ForgeGraph, ForgeGraphEdge, ForgeGraphNode } from '@sandforge/shared';
import { ForgeExecutor } from './ForgeExecutor.js';
import type { ExecuteOptions, FieldInfo, ForgeExecutorDeps } from './ForgeExecutor.js';
import { partialSummaryOf } from './interruptedRun.js';
import { selectRows, type FakeRow } from '../../test/fakeSoql.js';
import { parseSoql, selectFrom } from '../../test/memorySoql.js';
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
      // The approver of the opportunity, which `same` would keep.
      userLookups: { kept: 0, leftEmpty: 1 },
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

/*
 * A case's team member is a contact or a user, an event's invitee a contact, a
 * lead or a user: a lookup that can name a user beside objects the run copies
 * goes for the same user of the target, as one at a user alone does.
 */
describe('ForgeExecutor, a lookup that can name a user or a record the run copies', () => {
  const CASE = '500SRC000000001AAA';
  const CONTACT = '003SRC000000001AAA';
  const TEAM_FIELDS: Record<string, FieldInfo[]> = {
    Contact: [idField, text('LastName')],
    Case: [idField, text('Subject'), lookup('ContactId', 'Contact')],
    CaseTeamMember: [
      idField,
      lookup('ParentId', 'Case', { required: true, updateable: false }),
      lookup('MemberId', ['Contact', 'User'], { required: true, updateable: false }),
    ],
  };
  const SOURCE: Record<string, FakeRow[]> = {
    Contact: [{ Id: CONTACT, LastName: 'Lovelace' }],
    Case: [{ Id: CASE, Subject: 'Printer', ContactId: CONTACT }],
    CaseTeamMember: teamOf(CONTACT, SOURCE_OWNER, SOURCE_REP),
    User: sourceRows()['User'],
  };

  function teamOf(...members: string[]): FakeRow[] {
    return members.map((MemberId, i) => ({
      Id: `0B7SRC00000000${i}AAA`,
      ParentId: CASE,
      MemberId,
    }));
  }

  async function cloneTheTeam(
    owners: 'same' | 'me',
    source: Record<string, FakeRow[]> = SOURCE,
    dryRun = false,
    ownerMappings: Record<string, string> = {},
  ) {
    const lines: string[] = [];
    const sent: Record<string, Record<string, unknown>[]> = {};
    const users: FakeRow[] = [
      { Id: RUNNING_USER, Username: 'me@example.com', IsActive: true, UserType: 'Standard' },
      { Id: SOURCE_OWNER, Username: 'owner@example.com', IsActive: true, UserType: 'Standard' },
      { Id: TARGET_REP, Username: 'rep@example.com', IsActive: true, UserType: 'Standard' },
    ];
    let created = 0;
    const deps = {
      describeFields: vi.fn(async (_org: string, object: string) => [
        ...(TEAM_FIELDS[object] ?? [idField]),
      ]),
      queryRecords: vi.fn(async (org: string, soql: string) =>
        org === 'src' ? selectRows(source, soql) : selectRows({ User: users }, soql),
      ),
      insertRecords: vi.fn(async (_org: string, object: string, rows: Record<string, unknown>[]) =>
        rows.map((row) => {
          (sent[object] ??= []).push({ ...row });
          const id = `${object.slice(0, 3)}T${String(created++).padStart(11, '0')}AAA`;
          return { id, success: true, errors: [] };
        }),
      ),
      updateRecords: vi.fn(async (_org: string, _object: string, rows: Record<string, unknown>[]) =>
        rows.map((row) => ({ id: String(row['Id']), success: true, errors: [] })),
      ),
      runningUser: async () => RUNNING_USER,
    } satisfies ForgeExecutorDeps;
    const graph: ForgeGraph = {
      ...dealGraph(),
      nodes: [node('Case', 0), node('Contact', 1), node('CaseTeamMember', 1)],
      edges: [edge('Contact', 'Case'), edge('Case', 'CaseTeamMember', true)],
    };
    const summary = await new ForgeExecutor(deps).execute(
      graph,
      'src',
      'tgt',
      ({ message }) => {
        if (message) lines.push(message);
      },
      { rootRecordId: CASE, rootObjectApiName: 'Case', owners, dryRun, ownerMappings },
    );
    return {
      summary,
      members: (sent['CaseTeamMember'] ?? []).map((row) => row['MemberId']),
      line: lines.filter((line) => line.includes('CaseTeamMember')).at(-1),
    };
  }

  it('goes under same for the same user, by Id or by username, and for the copy of a contact', async () => {
    const { summary, members } = await cloneTheTeam('same');

    expect(members).toEqual([expect.stringMatching(/^ConT/), SOURCE_OWNER, TARGET_REP]);
    expect(summary.errors).toEqual([]);
    expect(summary.owners?.userLookups).toEqual({ kept: 2, leftEmpty: 0 });
  });

  it('holds back under same a member who is a user the target has nobody for, and leaves out a contact outside the clone', async () => {
    const gone = '005SRC000000009AAA';
    const { summary, members } = await cloneTheTeam('same', {
      ...SOURCE,
      CaseTeamMember: teamOf(CONTACT, gone, '003SRC000000002AAA', SOURCE_REP),
      User: [...SOURCE['User'], { Id: gone, Username: 'gone@example.com' }],
    });

    expect(members).toEqual([expect.stringMatching(/^ConT/), TARGET_REP]);
    expect(summary.errors).toEqual([
      expect.objectContaining({
        objectApiName: 'CaseTeamMember',
        failedCount: 1,
        samples: [
          {
            recordSummary: 'MemberId → User (1 record)',
            messages: [
              expect.stringContaining(
                'Not written: MemberId may not be left empty, and names a user the target has ' +
                  'nobody for. Give the target an active user of the same username: in VS Code,',
              ),
            ],
          },
        ],
      }),
    ]);
  });

  describe('of a member the target has nobody the same of', () => {
    const gone = '005SRC000000009AAA';
    const wayOut =
      'held back, naming a user the target has nobody for (--owners same finds one of the same ' +
      'username, --owner-map gives another)';
    const naming = (...members: string[]) => ({
      ...SOURCE,
      CaseTeamMember: teamOf(...members),
      User: [...SOURCE['User'], { Id: gone, Username: 'gone@example.com' }],
    });

    it.each([false, true])(
      'says it on the line of the object, with the way out (dry run: %s)',
      async (dryRun) => {
        const { line } = await cloneTheTeam('same', naming(CONTACT, gone, SOURCE_REP), dryRun);

        expect(line).toContain(`1 failed, 1 of them ${wayOut}`);
        expect(line).not.toContain('parent');
      },
    );

    it('says it of an object held back whole', async () => {
      const { line } = await cloneTheTeam('same', naming(gone));

      expect(line).toContain(`every record is ${wayOut}.`);
    });

    it.each([false, true])(
      'sends the member for the user of the target it is mapped to, and says nothing failed (dry run: %s)',
      async (dryRun) => {
        const { summary, members } = await cloneTheTeam(
          'same',
          naming(CONTACT, gone, SOURCE_REP),
          dryRun,
          { [gone]: RUNNING_USER },
        );

        expect(members).toEqual(
          dryRun ? [] : [expect.stringMatching(/^ConT/), RUNNING_USER, TARGET_REP],
        );
        expect(summary).toMatchObject({ failedCount: 0, errors: [] });
        // The user mapped owns no record of the clone, and was not mapped for nothing.
        expect(summary.owners?.mappedNotMet).toBeUndefined();
      },
    );

    it('leaves the member whose user the target holds to that user, whatever its owner is mapped to', async () => {
      const { members } = await cloneTheTeam('same', naming(SOURCE_REP), false, {
        [SOURCE_REP]: RUNNING_USER,
      });

      expect(members).toEqual([TARGET_REP]);
    });
  });

  it('holds the same member back in a simulation, which writes nothing', async () => {
    const gone = '005SRC000000009AAA';
    const source = {
      ...SOURCE,
      CaseTeamMember: teamOf(CONTACT, gone, SOURCE_REP),
      User: [...SOURCE['User'], { Id: gone, Username: 'gone@example.com' }],
    };
    const { summary, members } = await cloneTheTeam('same', source, true);

    expect(members).toEqual([]);
    // The contact, the case and the two members the target takes.
    expect(summary).toMatchObject({ successCount: 0, wouldInsertCount: 4, failedCount: 1 });
    expect(summary.errors[0].samples[0].recordSummary).toBe('MemberId → User (1 record)');
  });

  it('brings no member who is a user under me', async () => {
    const { members } = await cloneTheTeam('me');

    expect(members).toEqual([expect.stringMatching(/^ConT/)]);
  });
});

describe('ForgeExecutor, the owner of a parent brought from outside the graph', () => {
  const ASSET = '02iSRC000000001AAA';
  const ASSET_FIELDS = [idField, text('Name'), lookup('AccountId', 'Account', { required: true })];
  const ACCOUNT_FIELDS = [
    ...FIELDS['Account'],
    { ...lookup('OwnerId', 'User', { required: true }), defaultedOnCreate: true },
  ];

  /** The table of assets, whose account the clone never reads, a rep's own in each of the two orgs. */
  async function cloneTheAsset(options: ExecuteOptions) {
    const { deps, target } = dealOrgs();
    const account = { Id: ACCOUNT, Name: 'Customer', OwnerId: SOURCE_REP };
    const tables: Record<string, FakeRow[]> = {
      ...sourceRows(),
      Account: [account],
    };
    const assets = [{ Id: ASSET, Name: 'Boiler', AccountId: ACCOUNT }];
    const { queryRecords } = deps;
    const summary = await new ForgeExecutor({
      ...deps,
      describeFields: async (_org, object) =>
        ({ Asset: ASSET_FIELDS, Account: ACCOUNT_FIELDS })[object] ?? [idField],
      queryRecords: async (org, soql) => {
        if (org !== 'src') return queryRecords(org, soql);
        return soql.includes('FROM Asset') ? assets : selectRows(tables, soql);
      },
    }).execute(
      {
        nodes: [node('Asset', 0)],
        edges: [],
        totalRecords: 0,
        estimatedSizeMB: 0,
        estimatedDurationSeconds: 0,
      },
      'src',
      'tgt',
      () => undefined,
      { expandOrphanParents: true, ...options },
    );
    return { summary, sent: target.sent['Account']?.[0] };
  }

  it('is the same user in the target under same, as a row’s is, and is counted with theirs', async () => {
    const { summary, sent } = await cloneTheAsset({ owners: 'same' });
    expect(sent).toEqual({ Name: 'Customer', OwnerId: TARGET_REP });
    expect(summary.owners).toMatchObject({ kept: 1, byUsername: 1, toRunningUser: 0 });
  });

  it('is the user the owner mapping names, which is not said to own none of the records', async () => {
    const ownerMappings = { [SOURCE_REP]: SOURCE_OWNER };
    const { summary, sent } = await cloneTheAsset({ owners: 'me', ownerMappings });
    expect(sent?.['OwnerId']).toBe(SOURCE_OWNER);
    expect(summary.owners).toMatchObject({ choice: 'me', kept: 1 });
    expect(summary.owners).not.toHaveProperty('mappedNotMet');
  });

  it('is the user the run writes as under me, and when the user excluded the owner', async () => {
    const mine = await cloneTheAsset({ owners: 'me' });
    expect(mine.sent).toEqual({ Name: 'Customer' });
    expect(mine.summary.owners).toMatchObject({ kept: 0, toRunningUser: 1 });
    const excluded = await cloneTheAsset({
      owners: 'same',
      fieldExclusions: { Account: ['OwnerId'] },
    });
    expect(excluded.sent).toEqual({ Name: 'Customer' });
    expect(excluded.summary.owners).toBeUndefined();
  });
});

describe('ForgeExecutor, an owner mapped that owns none of the records of a clone', () => {
  const ADA = '005SRC000000001AAA';
  const BEN = '005SRC000000002AAA';
  const MISTYPED = '005SRC000000009AAA';
  const owner: FieldInfo = {
    ...lookup('OwnerId', 'User', { required: true }),
    defaultedOnCreate: true,
  };
  const OWNED: Record<string, FieldInfo[]> = {
    Account: [idField, text('Name'), owner],
    Case: [idField, text('Subject'), lookup('AccountId', 'Account', { required: true }), owner],
  };
  const NONE = { totalRecords: 0, estimatedSizeMB: 0, estimatedDurationSeconds: 0 };
  const FROM_THE_ACCOUNT = { rootRecordId: ACCOUNT, rootObjectApiName: 'Account' };

  /** Clone Ada's account and Ben's case under it; `insertAccount` answers for the account. */
  async function cloneTheAccount(
    options: ExecuteOptions,
    insertAccount: (executor: ForgeExecutor) => string[] = () => [],
    unreadable?: string,
  ) {
    const tables: Record<string, FakeRow[]> = {
      Account: [{ Id: ACCOUNT, Name: 'Customer', OwnerId: ADA }],
      Case: [{ Id: '500SRC000000001AAA', Subject: 'Printer', AccountId: ACCOUNT, OwnerId: BEN }],
    };
    const deps = {
      describeFields: vi.fn(async (_org: string, object: string) => OWNED[object] ?? [idField]),
      queryRecords: vi.fn(async (org: string, soql: string) => {
        // The target holds the user the owners are mapped to, and nothing else.
        if (org !== 'src') {
          return soql.includes(' FROM User') ? [{ Id: TARGET_REP, IsActive: true }] : [];
        }
        if (unreadable && soql.includes(` FROM ${unreadable}`)) throw new Error('QUERY_TIMEOUT');
        const statement = parseSoql(soql);
        return selectFrom(tables[statement.object] ?? [], statement).map((row) => ({ ...row }));
      }),
      insertRecords: vi.fn(async (_org: string, object: string, rows: Record<string, unknown>[]) =>
        rows.map(() => {
          const errors = object === 'Account' ? insertAccount(executor) : [];
          return errors.length > 0
            ? { id: '', success: false, errors }
            : { id: `${object.slice(0, 3)}TGT000000001AAA`, success: true, errors: [] };
        }),
      ),
      updateRecords: vi.fn(async () => []),
    } satisfies ForgeExecutorDeps;
    const executor: ForgeExecutor = new ForgeExecutor(deps);
    const graph: ForgeGraph = {
      nodes: [node('Account', 0), node('Case', 1)],
      edges: [edge('Account', 'Case', true)],
      ...NONE,
    };
    return executor
      .execute(graph, 'src', 'tgt', () => undefined, {
        ownerMappings: { [BEN]: TARGET_REP, [MISTYPED]: TARGET_REP },
        ...options,
      })
      .catch((err: unknown) => partialSummaryOf(err));
  }

  it('is named, and never one whose record was read and went no further: the account refused, the case is skipped', async () => {
    const summary = await cloneTheAccount(FROM_THE_ACCOUNT, () => [
      'REQUIRED_FIELD_MISSING: [Industry]',
    ]);

    expect(summary?.errors.some((error) => error.skipped === true)).toBe(true);
    expect(summary?.owners?.mappedNotMet).toEqual([MISTYPED]);
  });

  it('is named of a run stopped as it wrote its first records, every row read by then', async () => {
    const summary = await cloneTheAccount(FROM_THE_ACCOUNT, (executor) => {
      executor.abort();
      return [];
    });

    expect(summary?.successCount).toBe(1);
    expect(summary?.owners?.mappedNotMet).toEqual([MISTYPED]);
  });

  it.each([
    ['stopped before the next object’s read', {}, true, undefined],
    ['whose next object was skipped before its read', {}, false, undefined],
    ['that could not read an object', FROM_THE_ACCOUNT, undefined, 'Case'],
  ])('is not known of a run %s', async (_case, options, stops, unreadable) => {
    // Whole tables are written as they are read: what comes after was never read.
    const summary = await cloneTheAccount(
      options,
      (executor) => {
        if (stops) executor.abort();
        return stops === false ? ['REQUIRED_FIELD_MISSING: [Industry]'] : [];
      },
      unreadable,
    );

    expect(summary?.owners).toBeDefined();
    expect(summary?.owners).not.toHaveProperty('mappedNotMet');
  });
});

/*
 * A run of whole tables, or of the whole org, carries its owners as read,
 * which two sandboxes of one production share under their Id. Under `same`,
 * its default, an owner or a user the target holds no record of under its Id
 * is looked for under its username, a sandbox's name taken off, and a queue
 * under its developer name: between two sandboxes made apart, a queue of
 * another Id or a user created in each went to the user the run writes as.
 * Nothing more is read where the target holds every owner under its Id.
 */
describe('ForgeExecutor, whose the records of a run of whole tables go in as', () => {
  type Row = Record<string, unknown>;
  const SHARED_USER = '005SHR000000001AAA';
  const SHARED_QUEUE = '00GSHR000000001AAA';
  const SOURCE_ADA = '005SRC000000011AAA';
  const TARGET_ADA = '005TGT000000011AAA';
  const SOURCE_GONE = '005SRC000000012AAA';
  const SOURCE_QUEUE = '00GSRC000000011AAA';
  const TARGET_QUEUE = '00GTGT000000011AAA';
  const ME = '005TGT000000001AAA';

  const TABLE_FIELDS: Record<string, FieldInfo[]> = {
    Account: [
      idField,
      text('Name'),
      lookup('Approver__c', 'User'),
      { ...lookup('OwnerId', 'User', { required: true }), defaultedOnCreate: true },
    ],
    Case: [
      idField,
      text('Subject'),
      { ...lookup('OwnerId', ['Group', 'User'], { required: true }), defaultedOnCreate: true },
    ],
    CaseTeamMember: [idField, lookup('MemberId', ['Contact', 'User'], { required: true })],
    EventRelation: [
      idField,
      text('IsInvitee'),
      lookup('RelationId', ['Calendar', 'Contact', 'Lead', 'User']),
    ],
  };

  /** What an org holds besides the rows copied: its users, its queues, whether it is a sandbox. */
  interface Org {
    readonly sandbox: boolean;
    readonly users: Row[];
    readonly queues: Array<{ Id: string; DeveloperName: string; takes: string[] }>;
    readonly contacts?: Row[];
  }

  /** Two sandboxes of one production: the target holds every owner under its Id. */
  const ONE_PRODUCTION: { source: Org; target: Org } = {
    source: {
      sandbox: true,
      users: [{ Id: SHARED_USER, Username: 'ada@example.com.dev' }],
      queues: [{ Id: SHARED_QUEUE, DeveloperName: 'Support', takes: ['Case'] }],
    },
    target: {
      sandbox: true,
      users: [
        { Id: ME, Username: 'me@example.com.uat', IsActive: true, UserType: 'Standard' },
        { Id: SHARED_USER, Username: 'ada@example.com.uat', IsActive: true, UserType: 'Standard' },
      ],
      queues: [{ Id: SHARED_QUEUE, DeveloperName: 'Support', takes: ['Case'] }],
    },
  };

  /** Two sandboxes made apart: the same user and queue under other Ids, and a user the target lacks. */
  const MADE_APART: { source: Org; target: Org } = {
    source: {
      sandbox: true,
      users: [
        { Id: SOURCE_ADA, Username: 'ada@example.com.dev' },
        { Id: SOURCE_GONE, Username: 'gone@example.com.dev' },
      ],
      queues: [{ Id: SOURCE_QUEUE, DeveloperName: 'Support', takes: ['Case'] }],
    },
    target: {
      sandbox: true,
      users: [
        { Id: ME, Username: 'me@example.com.uat', IsActive: true, UserType: 'Standard' },
        { Id: TARGET_ADA, Username: 'ada@example.com.uat', IsActive: true, UserType: 'Standard' },
      ],
      queues: [{ Id: TARGET_QUEUE, DeveloperName: 'Support', takes: ['Case'] }],
    },
  };

  /** An org's tables: the rows copied, and its users, queues and organization. */
  function tablesOf(org: Org, rows: Record<string, Row[]> = {}): Record<string, Row[]> {
    return {
      ...rows,
      ...(org.contacts ? { Contact: org.contacts } : {}),
      User: org.users,
      Group: org.queues.map(({ Id, DeveloperName }) => ({ Id, DeveloperName, Type: 'Queue' })),
      QueueSobject: org.queues.flatMap(({ Id, takes }) =>
        takes.map((SobjectType) => ({ QueueId: Id, SobjectType })),
      ),
      Organization: [{ Id: '00D000000000001AAA', IsSandbox: org.sandbox }],
    };
  }

  /** The rows a statement selects of `tables`, as an org answers them. */
  function answer(tables: Record<string, Row[]>, soql: string): Row[] {
    const statement = parseSoql(soql);
    const selected = selectFrom(tables[statement.object] ?? [], statement);
    if (statement.columns === null) return [{ expr0: selected.length }];
    const columns = statement.columns;
    return selected.map((row) => Object.fromEntries(columns.map((name) => [name, row[name]])));
  }

  /** Copy the tables of `rows` from one org to the other, and what came of it. */
  async function copyTables(
    orgs: { source: Org; target: Org },
    rows: Record<string, Row[]>,
    options: ExecuteOptions = {},
  ) {
    const source = tablesOf(orgs.source, rows);
    const target = tablesOf(orgs.target);
    /** The statements each org was asked. */
    const read: string[] = [];
    const asked: string[] = [];
    const sent: Record<string, Row[]> = {};
    let created = 0;
    const deps = {
      describeFields: vi.fn(async (org: string, object: string) => [
        ...(TABLE_FIELDS[object] ?? []),
        // What the target alone has: where a field map may send the approver.
        ...(org === 'tgt' && object === 'Account' ? [lookup('Reviewer__c', 'User')] : []),
      ]),
      queryRecords: vi.fn(async (org: string, soql: string) => {
        (org === 'src' ? read : asked).push(soql);
        return answer(org === 'src' ? source : target, soql);
      }),
      insertRecords: vi.fn(async (_org: string, object: string, list: Row[]) =>
        list.map((row) => {
          (sent[object] ??= []).push({ ...row });
          const id = `${object.slice(0, 3)}T${String(created++).padStart(11, '0')}AAA`;
          return { id, success: true, errors: [] };
        }),
      ),
      updateRecords: vi.fn(async (_org: string, _object: string, list: Row[]) =>
        list.map((row) => ({ id: String(row['Id']), success: true, errors: [] })),
      ),
      runningUser: async () => ME,
    } satisfies ForgeExecutorDeps;
    const graph: ForgeGraph = {
      nodes: Object.entries(rows).map(([object, list]) => ({
        ...node(object, 0),
        recordCount: list.length,
      })),
      edges: [],
      totalRecords: 0,
      estimatedSizeMB: 0,
      estimatedDurationSeconds: 0,
    };
    const summary = await new ForgeExecutor(deps).execute(
      graph,
      'src',
      'tgt',
      () => undefined,
      options,
    );
    return { summary, sent, read, asked };
  }

  /** The statements that look for an owner past its Id: usernames, queue names, whether an org is a sandbox. */
  const LOOKS_PAST_THE_ID = /Username|DeveloperName|QueueSobject|FROM Organization/;

  for (const [run, options] of [
    ['of whole tables', {}],
    ['of the whole org', { stream: { everything: true } }],
  ] as const) {
    describe(`a run ${run}`, () => {
      it('keeps the owners the target holds under their Id, reading nothing more', async () => {
        const { summary, sent, read, asked } = await copyTables(
          ONE_PRODUCTION,
          {
            Account: [
              {
                Id: '001SRC000000001AAA',
                Name: 'Acme',
                Approver__c: SHARED_USER,
                OwnerId: SHARED_USER,
              },
            ],
            Case: [{ Id: '500SRC000000001AAA', Subject: 'Printer', OwnerId: SHARED_QUEUE }],
          },
          options,
        );

        expect(sent['Account']).toEqual([
          { Name: 'Acme', Approver__c: SHARED_USER, OwnerId: SHARED_USER },
        ]);
        expect(sent['Case']).toEqual([{ Subject: 'Printer', OwnerId: SHARED_QUEUE }]);
        expect([...read, ...asked].filter((soql) => LOOKS_PAST_THE_ID.test(soql))).toEqual([]);
        expect(summary.owners).toEqual({
          choice: 'same',
          kept: 2,
          byUsername: 0,
          toRunningUser: 0,
          reasons: { notInTarget: 0, inactive: 0, queueMissing: 0 },
          userLookups: { kept: 1, leftEmpty: 0 },
        });
      });

      it('sends the same user of the target into a lookup a field map gives another name', async () => {
        const { sent } = await copyTables(
          MADE_APART,
          {
            Account: [
              { Id: '001SRC000000001AAA', Name: 'Acme', Approver__c: SOURCE_ADA },
              { Id: '001SRC000000002AAA', Name: 'Gone', Approver__c: SOURCE_GONE },
            ],
          },
          { ...options, fieldMappings: { Account: { Approver__c: 'Reviewer__c' } } },
        );

        expect(sent['Account']).toEqual([
          { Name: 'Acme', Reviewer__c: TARGET_ADA },
          { Name: 'Gone' },
        ]);
      });

      it('keeps a queue of another Id under its developer name, and a user under its username, the sandbox name changed', async () => {
        const { summary, sent } = await copyTables(
          MADE_APART,
          {
            Account: [
              {
                Id: '001SRC000000001AAA',
                Name: 'Acme',
                Approver__c: SOURCE_ADA,
                OwnerId: SOURCE_ADA,
              },
              {
                Id: '001SRC000000002AAA',
                Name: 'Gone',
                Approver__c: SOURCE_GONE,
                OwnerId: SOURCE_GONE,
              },
            ],
            Case: [{ Id: '500SRC000000001AAA', Subject: 'Printer', OwnerId: SOURCE_QUEUE }],
          },
          options,
        );

        expect(sent['Account']).toEqual([
          { Name: 'Acme', Approver__c: TARGET_ADA, OwnerId: TARGET_ADA },
          { Name: 'Gone' },
        ]);
        expect(sent['Case']).toEqual([{ Subject: 'Printer', OwnerId: TARGET_QUEUE }]);
        expect(summary.owners).toEqual({
          choice: 'same',
          kept: 2,
          byUsername: 1,
          toRunningUser: 1,
          reasons: { notInTarget: 1, inactive: 0, queueMissing: 0 },
          userLookups: { kept: 1, leftEmpty: 1 },
        });
      });

      it('sends the same user of the target into a lookup that can name a contact too, and holds back a member the target holds nobody the same of', async () => {
        const SHARED_CONTACT = '003SHR000000001AAA';
        const { summary, sent, asked } = await copyTables(
          { ...MADE_APART, target: { ...MADE_APART.target, contacts: [{ Id: SHARED_CONTACT }] } },
          {
            CaseTeamMember: [SOURCE_ADA, ME, SHARED_CONTACT, SOURCE_GONE].map((MemberId, i) => ({
              Id: `0B7SRC00000000${i}AAA`,
              MemberId,
            })),
            EventRelation: [SOURCE_ADA, SOURCE_GONE].map((RelationId, i) => ({
              Id: `0REXRC00000000${i}AAA`,
              IsInvitee: true,
              RelationId,
            })),
          },
          options,
        );

        // A contact the target holds goes as read, asked of its contacts alone.
        expect(sent['CaseTeamMember']?.map((row) => row['MemberId'])).toEqual([
          TARGET_ADA,
          ME,
          SHARED_CONTACT,
        ]);
        expect(asked.filter((soql) => soql.includes(SHARED_CONTACT))).toEqual([
          `SELECT Id FROM Contact WHERE Id IN ('${SHARED_CONTACT}')`,
        ]);
        // One that may be empty goes without, and is said to name a user.
        expect(sent['EventRelation']).toEqual([
          { IsInvitee: true, RelationId: TARGET_ADA },
          { IsInvitee: true },
        ]);
        expect(summary.owners?.userLookups).toEqual({ kept: 3, leftEmpty: 0 });
        const said = summary.errors.flatMap((error) =>
          (error.samples ?? []).map((sample) => `${error.objectApiName} ${sample.recordSummary}`),
        );
        expect(said).toEqual([
          expect.stringMatching(/^CaseTeamMember MemberId → User /),
          'EventRelation RelationId → User (1 record)',
        ]);
        expect(summary.failedCount).toBe(1);
      });

      it('gives every record the user it writes as under me, looking for no owner', async () => {
        const { summary, sent, read, asked } = await copyTables(
          MADE_APART,
          { Case: [{ Id: '500SRC000000001AAA', Subject: 'Printer', OwnerId: SOURCE_QUEUE }] },
          { ...options, owners: 'me' },
        );

        expect(sent['Case']).toEqual([{ Subject: 'Printer' }]);
        expect([...read, ...asked].filter((soql) => LOOKS_PAST_THE_ID.test(soql))).toEqual([]);
        expect(summary.owners).toMatchObject({ choice: 'me', kept: 0, toRunningUser: 1 });
      });
    });
  }

  it('gives a team member of a user the target holds under another Id the same user, as a clone of a record does', async () => {
    // The deal's tables, its rep's user made apart in the target under the
    // same username: before, the member was held back for want of its user.
    const tables = sourceRows();
    const target = new TeamSellingOrg({ runningUser: RUNNING_USER, splitTypes: [] });
    target.tables['User'] = [
      { Id: RUNNING_USER, Username: 'me@example.com', IsActive: true, UserType: 'Standard' },
      { Id: SOURCE_OWNER, Username: 'owner@example.com', IsActive: true, UserType: 'Standard' },
      { Id: TARGET_REP, Username: 'rep@example.com', IsActive: true, UserType: 'Standard' },
    ];
    const deps = {
      describeFields: vi.fn(async (_org: string, object: string) => FIELDS[object] ?? [idField]),
      queryRecords: vi.fn(async (org: string, soql: string) => {
        if (org === 'src') return answer(tables, soql);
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

    const summary = await new ForgeExecutor(deps).execute(
      dealGraph(),
      'src',
      'tgt',
      () => undefined,
    );

    expect(target.sent['Opportunity']?.[0]['OwnerId']).toBe(SOURCE_OWNER);
    expect(target.sent['Opportunity']?.[0]).not.toHaveProperty('Approver__c');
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

  it('counts the same in a dry run of whole tables, which writes nothing', async () => {
    const { summary, sent } = await copyTables(
      MADE_APART,
      { Case: [{ Id: '500SRC000000001AAA', Subject: 'Printer', OwnerId: SOURCE_QUEUE }] },
      { dryRun: true },
    );

    expect(sent).toEqual({});
    expect(summary.owners).toMatchObject({ choice: 'same', kept: 1, toRunningUser: 0 });
  });
});

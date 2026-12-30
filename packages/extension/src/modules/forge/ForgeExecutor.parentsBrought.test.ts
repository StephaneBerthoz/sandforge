import { describe, it, expect, vi } from 'vitest';
import type { ForgeGraph, ForgeGraphEdge, ForgeGraphNode } from '@sandforge/shared';
import { ForgeExecutor } from './ForgeExecutor.js';
import type { ExecuteOptions, FieldInfo, ForgeExecutorDeps } from './ForgeExecutor.js';
import { writePlanOf } from './ForgeRunGate.js';
import { finishedRunStatus } from './runResult.js';
import { selectRows, type FakeRow } from '../../test/fakeSoql.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * A record under the record a clone starts from, whose other parent — one it
 * cannot be written without — is a record the clone had not met. An
 * opportunity had two contact roles, the second held by a contact of another
 * account: the role was left out, the run succeeded, and nothing said it.
 */

const idField: FieldInfo = { name: 'Id', queryable: true, createable: false, isReference: false };
const text = (name: string): FieldInfo => ({
  name,
  queryable: true,
  createable: true,
  updateable: true,
  isReference: false,
});
const lookup = (name: string, target: string, required = false): FieldInfo => ({
  name,
  queryable: true,
  createable: true,
  updateable: !required,
  isReference: true,
  referenceTo: [target],
  nillable: !required,
});

const ACCOUNT_A = '001000000000001AAA';
const ACCOUNT_B = '001000000000002AAA';
const OWN = '003000000000001AAA';
const PARTNER = '003000000000002AAA';
const DEAL = '006000000000001AAA';
const OTHER_DEAL = '006000000000002AAA';
const PROJECT_1 = 'a0P000000000001AAA';
const PROJECT_2 = 'a0P000000000002AAA';

const FIELDS: Record<string, FieldInfo[]> = {
  Account: [idField, text('Name'), lookup('Main_Project__c', 'Project__c')],
  Contact: [idField, text('Name'), text('LastName'), lookup('AccountId', 'Account')],
  Opportunity: [idField, text('Name'), lookup('AccountId', 'Account')],
  OpportunityContactRole: [
    idField,
    text('Role'),
    lookup('OpportunityId', 'Opportunity', true),
    lookup('ContactId', 'Contact', true),
  ],
  AccountContactRelation: [
    idField,
    text('Roles'),
    lookup('AccountId', 'Account', true),
    lookup('ContactId', 'Contact', true),
  ],
  Case: [idField, text('Subject'), lookup('ContactId', 'Contact')],
  Agreement__c: [
    idField,
    text('Name'),
    lookup('Account__c', 'Account'),
    lookup('Signer__c', 'Contact'),
  ],
  Project__c: [idField, text('Name')],
  Assignment__c: [
    idField,
    text('Name'),
    lookup('Account__c', 'Account', true),
    lookup('Project__c', 'Project__c', true),
  ],
};

/**
 * Two accounts with a contact and a deal each. The first account's deal has a
 * role for each contact, and the first account's contact one on the other deal.
 */
function sourceRows(): Record<string, FakeRow[]> {
  return {
    Account: [
      { Id: ACCOUNT_A, Name: 'A', Main_Project__c: null },
      { Id: ACCOUNT_B, Name: 'B', Main_Project__c: null },
    ],
    Contact: [
      { Id: OWN, Name: 'own', LastName: 'Own', AccountId: ACCOUNT_A },
      { Id: PARTNER, Name: 'partner', LastName: 'Partner', AccountId: ACCOUNT_B },
    ],
    Opportunity: [
      { Id: DEAL, Name: 'deal', AccountId: ACCOUNT_A },
      { Id: OTHER_DEAL, Name: 'other deal', AccountId: ACCOUNT_B },
    ],
    OpportunityContactRole: [
      { Id: '00K000000000001AAA', Role: 'role own', OpportunityId: DEAL, ContactId: OWN },
      { Id: '00K000000000002AAA', Role: 'role partner', OpportunityId: DEAL, ContactId: PARTNER },
      { Id: '00K000000000003AAA', Role: 'role else', OpportunityId: OTHER_DEAL, ContactId: OWN },
    ],
    AccountContactRelation: [
      { Id: '07k000000000001AAA', Roles: 'R1', AccountId: ACCOUNT_A, ContactId: OWN },
      { Id: '07k000000000002AAA', Roles: 'R2', AccountId: ACCOUNT_B, ContactId: OWN },
      { Id: '07k000000000003AAA', Roles: 'R3', AccountId: ACCOUNT_A, ContactId: PARTNER },
    ],
    Case: [{ Id: '500000000000001AAA', Subject: 'case of the partner', ContactId: PARTNER }],
    Agreement__c: [
      { Id: 'a0G000000000001AAA', Name: 'G1', Account__c: ACCOUNT_A, Signer__c: PARTNER },
    ],
    Project__c: [
      { Id: PROJECT_1, Name: 'P1' },
      { Id: PROJECT_2, Name: 'P2' },
    ],
    Assignment__c: [
      { Id: 'a0J000000000001AAA', Name: 'J1', Account__c: ACCOUNT_A, Project__c: PROJECT_1 },
      { Id: 'a0J000000000002AAA', Name: 'J2', Account__c: ACCOUNT_A, Project__c: PROJECT_2 },
      { Id: 'a0J000000000003AAA', Name: 'J3', Account__c: ACCOUNT_B, Project__c: PROJECT_1 },
    ],
  };
}

const node = (objectApiName: string, level: number): ForgeGraphNode => ({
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
});

/** The graph of `objects`, the first its root, with an edge per lookup between them. */
function graphOf(...objects: string[]): ForgeGraph {
  const edges = objects.flatMap((child) =>
    FIELDS[child].flatMap((field) =>
      (field.referenceTo ?? [])
        .filter((parent) => objects.includes(parent))
        .map((parent): ForgeGraphEdge => ({
          sourceObject: parent,
          targetObject: child,
          relationshipName: `${parent}.${field.name}`,
          type: 'lookup',
          ...(field.nillable === false ? { required: true } : {}),
        })),
    ),
  );
  return {
    nodes: objects.map((object, i) => node(object, i === 0 ? 0 : 1)),
    edges,
    totalRecords: 0,
    estimatedSizeMB: 0,
    estimatedDurationSeconds: 0,
  };
}

/** Clone the graph from `options`, and tell what the target was sent and what the run said. */
async function clone(
  graph: ForgeGraph,
  options: ExecuteOptions,
  {
    tables = sourceRows(),
    refused = () => false,
    refuses = () => false,
    inTarget = () => [],
  }: {
    tables?: Record<string, FakeRow[]>;
    /** The counts the source refuses. */
    refused?: (soql: string) => boolean;
    /** The rows the target refuses. */
    refuses?: (object: string, row: Record<string, unknown>) => boolean;
    /** What the target answers a read of its own records. */
    inTarget?: (soql: string) => FakeRow[];
  } = {},
) {
  const inserted: Record<string, Array<Record<string, unknown>>> = {};
  /** The id each row written got, by the name it went in with. */
  const given: Record<string, string> = {};
  const asked: string[] = [];
  const said: string[] = [];
  let made = 0;
  const deps: ForgeExecutorDeps = {
    describeFields: async (_org, object) => FIELDS[object] ?? [idField],
    queryRecords: async (org, soql) => {
      if (org !== 'src') return inTarget(soql);
      asked.push(soql);
      return selectRows(tables, soql);
    },
    countRecords: async (_org, soql) => {
      asked.push(soql);
      if (refused(soql)) throw new Error('QUERY_TIMEOUT');
      return selectRows(tables, soql).length;
    },
    insertRecords: async (_org, object, rows) => {
      (inserted[object] ??= []).push(...rows);
      return rows.map((row) => {
        if (refuses(object, row)) {
          return { id: '', success: false, errors: ['FIELD_CUSTOM_VALIDATION_EXCEPTION: no'] };
        }
        const id = `a00T${String(++made).padStart(11, '0')}AAA`;
        given[String(row['Name'])] = id;
        return { id, success: true, errors: [] };
      });
    },
    updateRecords: async (_org, _object, rows) =>
      rows.map((row) => ({ id: String(row['Id']), success: true, errors: [] })),
  };
  const summary = await new ForgeExecutor(deps).execute(
    graph,
    'src',
    'tgt',
    (event) => said.push(event.message ?? ''),
    options,
  );
  const names = (object: string): unknown[] =>
    (inserted[object] ?? []).map((r) => r['Name'] ?? r['Role'] ?? r['Roles'] ?? r['Subject']);
  const notes = (object: string): string[] =>
    summary.errors
      .filter((e) => e.objectApiName === object)
      .flatMap((e) => e.samples.flatMap((s) => s.messages));
  return { summary, inserted, given, names, notes, asked, said };
}

const FROM_THE_DEAL: ExecuteOptions = { rootRecordId: DEAL, rootObjectApiName: 'Opportunity' };
const FROM_THE_ACCOUNT: ExecuteOptions = { rootRecordId: ACCOUNT_A, rootObjectApiName: 'Account' };
const DEAL_GRAPH = () =>
  graphOf('Opportunity', 'Account', 'OpportunityContactRole', 'Contact', 'Case');

describe('ForgeExecutor, a record under the root whose other required parent the clone had not met', () => {
  it('clones both contact roles of a deal, one held by a contact of another account', async () => {
    const { names, summary, inserted } = await clone(DEAL_GRAPH(), FROM_THE_DEAL);

    expect(names('OpportunityContactRole')).toEqual(['role own', 'role partner']);
    expect(names('Contact')).toEqual(['own', 'partner']);
    // Each role on the contact it names, none left without one.
    expect(
      inserted['OpportunityContactRole'].every((r) => typeof r['ContactId'] === 'string'),
    ).toBe(true);
    expect(summary.failedCount).toBe(0);
    expect(finishedRunStatus(summary)).toBe('success');
  });

  it('reads nothing under the contact it brings: not its account, its cases, nor its other roles', async () => {
    const { names } = await clone(DEAL_GRAPH(), FROM_THE_DEAL);

    expect(names('Account')).toEqual(['A']);
    expect(names('Case')).toEqual([]);
    expect(names('Opportunity')).toEqual(['deal']);
  });

  it('writes the contact it brings without its account, which the clone does not hold', async () => {
    const { inserted } = await clone(DEAL_GRAPH(), FROM_THE_DEAL);

    const contacts = new Map(inserted['Contact'].map((row) => [row['Name'], row]));
    expect(contacts.get('own')?.['AccountId']).toEqual(expect.any(String));
    expect(contacts.get('partner')?.['AccountId'] ?? null).toBeNull();
  });

  it('counts the contact in a dry run, and says which records need it', async () => {
    const { said, summary, inserted } = await clone(DEAL_GRAPH(), {
      ...FROM_THE_DEAL,
      dryRun: true,
    });

    expect(inserted).toEqual({});
    expect(said).toContain(
      '[dry-run] Contact: 1 more record(s) would be inserted, which the OpportunityContactRole ' +
        'records cannot be written without: read by id, nothing read under them',
    );
    expect(summary.readByObject).toContainEqual({ objectApiName: 'Contact', read: 2 });
  });

  it('clones every assignment of an account to a project, whichever project the account itself names', async () => {
    const tables = sourceRows();
    tables.Account[0].Main_Project__c = PROJECT_1;

    const { names } = await clone(
      graphOf('Account', 'Project__c', 'Assignment__c'),
      FROM_THE_ACCOUNT,
      {
        tables,
      },
    );

    expect(names('Assignment__c')).toEqual(['J1', 'J2']);
    expect(names('Project__c')).toEqual(['P1', 'P2']);
  });

  it('asks the root’s records once, under the root alone, when that takes them all', async () => {
    const { asked } = await clone(DEAL_GRAPH(), FROM_THE_DEAL);

    expect(
      asked.filter(
        (soql) => soql.includes('FROM OpportunityContactRole') && !soql.includes('COUNT'),
      ),
    ).toEqual([
      `SELECT Id, Role, OpportunityId, ContactId FROM OpportunityContactRole WHERE OpportunityId IN ('${DEAL}')`,
    ]);
  });

  it('holds a role to the contacts read when the ids of the source stay on lookups it does not map', async () => {
    // `keep` names the target's own records by the source's ids: none is read for them.
    const { names } = await clone(DEAL_GRAPH(), { ...FROM_THE_DEAL, referenceFallback: 'keep' });

    expect(names('OpportunityContactRole')).toEqual(['role own']);
  });
});

describe('ForgeExecutor, the records a clone leaves out for a parent outside it', () => {
  it('leaves out the relation of a cloned contact to another account, and says how many', async () => {
    const { names, notes, summary } = await clone(
      graphOf('Account', 'Contact', 'AccountContactRelation'),
      FROM_THE_ACCOUNT,
    );

    expect(names('AccountContactRelation')).toEqual(['R1']);
    expect(notes('AccountContactRelation')).toEqual([
      '2 AccountContactRelation records under the records cloned were left out: each names, in ' +
        'AccountId or ContactId, a record outside the clone, which it cannot be written without. ' +
        'A clone that starts from those Account or Contact records brings them.',
    ]);
    expect(finishedRunStatus(summary)).toBe('success');
  });

  it('brings the relation once the clone starts from both accounts', async () => {
    const { names, notes } = await clone(graphOf('Account', 'Contact', 'AccountContactRelation'), {
      rootObjectApiName: 'Account',
      roots: { objectApiName: 'Account', ids: [ACCOUNT_A, ACCOUNT_B], cap: 200 },
    });

    expect(names('AccountContactRelation')).toEqual(['R1', 'R2', 'R3']);
    expect(notes('AccountContactRelation')).toEqual([]);
  });

  it('leaves out, two levels under the account, the roles that name a contact or a deal of another, and says it', async () => {
    const graph = graphOf('Account', 'Opportunity', 'Contact', 'OpportunityContactRole');
    const { names, notes } = await clone(graph, FROM_THE_ACCOUNT);

    expect(names('Opportunity')).toEqual(['deal']);
    expect(names('OpportunityContactRole')).toEqual(['role own']);
    expect(notes('OpportunityContactRole')).toEqual([
      '2 OpportunityContactRole records under the records cloned were left out: each names, in ' +
        'OpportunityId or ContactId, a record outside the clone, which it cannot be written ' +
        'without. A clone that starts from those Opportunity or Contact records brings them.',
    ]);
    // The way out it names: from the deal, the partner's role comes with it.
    const fromTheDeal = await clone(DEAL_GRAPH(), FROM_THE_DEAL);
    expect(fromTheDeal.names('OpportunityContactRole')).toContain('role partner');
  });

  it('says how many relations it leaves out of an account with more contacts than a statement can name', async () => {
    const tables = sourceRows();
    for (let i = 3; i <= 601; i++) {
      tables.Contact.push({
        Id: `003${String(i).padStart(12, '0')}AAA`,
        Name: `contact ${i}`,
        AccountId: ACCOUNT_A,
      });
    }

    const { names, notes, asked } = await clone(
      graphOf('Account', 'Contact', 'AccountContactRelation'),
      FROM_THE_ACCOUNT,
      { tables },
    );

    expect(names('Contact')).toHaveLength(600);
    expect(names('AccountContactRelation')).toEqual(['R1']);
    expect(notes('AccountContactRelation')).toEqual([
      '2 AccountContactRelation records under the records cloned were left out: each names, in ' +
        'AccountId or ContactId, a record outside the clone, which it cannot be written without. ' +
        'A clone that starts from those Account or Contact records brings them.',
    ]);
    expect(
      asked.filter((soql) => soql.startsWith('SELECT COUNT() FROM AccountContactRelation')),
    ).not.toHaveLength(0);
  });

  it('says it could not count the relations it leaves out when the org refuses the count', async () => {
    const { notes, summary } = await clone(
      graphOf('Account', 'Contact', 'AccountContactRelation'),
      FROM_THE_ACCOUNT,
      {
        refused: (soql) => soql.startsWith('SELECT COUNT() FROM AccountContactRelation'),
      },
    );

    expect(notes('AccountContactRelation')).toEqual([
      'The AccountContactRelation records under the records cloned that name, in AccountId or ' +
        'ContactId, a record outside the clone could not be counted: any such record was left ' +
        'out, as it cannot be written without it. A clone that starts from those Account or ' +
        'Contact records brings them.',
    ]);
    expect(finishedRunStatus(summary)).toBe('success');
  });

  it('counts none, and says nothing, when no record is left out', async () => {
    const tables = sourceRows();
    tables.AccountContactRelation = [tables.AccountContactRelation[0]];
    const { notes } = await clone(
      graphOf('Account', 'Contact', 'AccountContactRelation'),
      FROM_THE_ACCOUNT,
      { tables },
    );

    expect(notes('AccountContactRelation')).toEqual([]);
  });

  it('counts within the filter on the object: a record the filter keeps out was not left out', async () => {
    const { notes } = await clone(graphOf('Account', 'Contact', 'AccountContactRelation'), {
      ...FROM_THE_ACCOUNT,
      objectSoqlFilters: { AccountContactRelation: "Roles = 'R2'" },
    });

    expect(notes('AccountContactRelation')[0]).toMatch(/^1 AccountContactRelation record /);
  });
});

describe('ForgeExecutor, a clone whose filter on an object keeps the parents of its rows out', () => {
  const NO_CONTACT: ExecuteOptions = {
    ...FROM_THE_ACCOUNT,
    objectSoqlFilters: { Contact: "Name = 'nobody'" },
  };
  const RELATIONS = () => graphOf('Account', 'Contact', 'AccountContactRelation');
  const LEFT_OUT =
    '2 AccountContactRelation records under the records cloned were left out: each names, in ' +
    'ContactId, a record outside the clone, which it cannot be written without. A clone that ' +
    'starts from those Contact records brings them. The filter on Contact may be what keeps ' +
    'those records out.';

  it('leaves out and counts the relations of the account when the filter keeps no contact, and sends none', async () => {
    const { inserted, notes, summary, asked } = await clone(RELATIONS(), NO_CONTACT);

    expect(Object.keys(inserted)).toEqual(['Account']);
    expect(notes('AccountContactRelation')).toEqual([LEFT_OUT]);
    expect(summary.failedCount).toBe(0);
    expect(finishedRunStatus(summary)).toBe('success');
    expect(asked.join(' | ')).not.toContain('IN ()');
  });

  it('says the same in a dry run', async () => {
    const { notes, summary } = await clone(RELATIONS(), { ...NO_CONTACT, dryRun: true });

    expect(notes('AccountContactRelation')).toEqual([LEFT_OUT]);
    expect(summary.wouldInsertCount).toBe(1);
    expect(summary.failedCount).toBe(0);
  });

  it('leaves them out all the same when another record names one of those contacts', async () => {
    const { inserted, notes } = await clone(
      graphOf('Account', 'Contact', 'Agreement__c', 'AccountContactRelation'),
      NO_CONTACT,
    );

    expect(Object.keys(inserted).sort()).toEqual(['Account', 'Agreement__c']);
    expect(notes('AccountContactRelation')).toEqual([LEFT_OUT]);
  });

  it('says once, without a filter, why the relation of an account that has no contact of its own is not written, and never that it was left out', async () => {
    const tables = sourceRows();
    tables.Contact = tables.Contact.filter((contact) => contact['Id'] === PARTNER);
    tables.AccountContactRelation = [tables.AccountContactRelation[2]];
    const { names, notes, asked } = await clone(RELATIONS(), FROM_THE_ACCOUNT, { tables });

    expect(names('Contact')).toEqual([]);
    expect(notes('AccountContactRelation')).toEqual([
      expect.stringMatching(/^Not written: its contact is outside the clone and so is the account/),
    ]);
    expect(asked.join(' | ')).not.toContain('IN ()');
  });

  it('says of the relation a run that fetches parents cannot write that it was not written, never that it was left out', async () => {
    const { names, notes } = await clone(RELATIONS(), { ...NO_CONTACT, expandOrphanParents: true });

    // The contact of another account stays where it is: the target would refuse its relation.
    expect(names('Contact')).toEqual(['own']);
    expect(names('AccountContactRelation')).toEqual(['R1']);
    expect(notes('AccountContactRelation')).toEqual([
      expect.stringMatching(/^Not written: its contact is outside the clone and so is the account/),
    ]);
  });

  it('leaves out the roles of a contact cloned when the filter keeps no deal', async () => {
    const { names, inserted, notes } = await clone(
      graphOf('Account', 'Opportunity', 'Contact', 'OpportunityContactRole'),
      { ...FROM_THE_ACCOUNT, objectSoqlFilters: { Opportunity: "Name = 'none'" } },
    );

    expect(names('Contact')).toEqual(['own']);
    expect(inserted).not.toHaveProperty('OpportunityContactRole');
    expect(notes('OpportunityContactRole')[0]).toMatch(
      /^2 OpportunityContactRole records .* in OpportunityId, a record outside the clone/,
    );
  });

  it('holds back, and says why, what is under the root itself and needs a record the filter keeps out', async () => {
    const filtered = { objectSoqlFilters: { Project__c: "Name = 'P2'" } };
    const graph = () => graphOf('Account', 'Project__c', 'Assignment__c');
    const { names, notes, summary } = await clone(graph(), { ...FROM_THE_ACCOUNT, ...filtered });

    // Sent without its project, J1 was refused for want of it.
    expect(names('Assignment__c')).toEqual(['J2']);
    expect(summary.failedCount).toBe(1);
    expect(notes('Assignment__c')).toEqual([
      'Not written: Project__c may not be left empty, and the Project__c it points at was not ' +
        'written by this run.',
      `Project__c ${PROJECT_1}: the filter on Project__c keeps it out of the clone.`,
    ]);
    const dry = await clone(graph(), { ...FROM_THE_ACCOUNT, ...filtered, dryRun: true });
    expect(dry.summary.failedCount).toBe(1);
    expect(dry.notes('Assignment__c')).toEqual(notes('Assignment__c'));
  });
});

describe('ForgeExecutor, the parents Auto-fetch parents brings along', () => {
  const GRAPH = () => graphOf('Account', 'Project__c', 'Assignment__c');
  /** The account's two assignments each name a project the filter on projects keeps out. */
  const BRINGING: ExecuteOptions = {
    ...FROM_THE_ACCOUNT,
    objectSoqlFilters: { Project__c: "Name = 'none'" },
    expandOrphanParents: true,
  };

  it('counts them with what the run created, and names them apart', async () => {
    // Run for real, a contact brought along for a relation was written, a
    // person's name and email in it, and the run said one record created.
    const { names, summary } = await clone(GRAPH(), BRINGING);

    expect(names('Project__c')).toEqual(['P1', 'P2']);
    expect(summary.orphanParentsCopied).toEqual([{ objectApiName: 'Project__c', rows: 2 }]);
    expect(summary.successCount).toBe(5);
    expect(summary.createdByObject.flatMap((o) => o.sourceIds)).toHaveLength(5);
  });

  it('counts none the target refused, and says nothing when none came along', async () => {
    const { summary } = await clone(GRAPH(), BRINGING, {
      refuses: (object, row) => object === 'Project__c' && row['Name'] === 'P2',
    });
    expect(summary.orphanParentsCopied).toEqual([{ objectApiName: 'Project__c', rows: 1 }]);
    // The account, a project and its assignment.
    expect(summary.successCount).toBe(3);

    const without = await clone(GRAPH(), FROM_THE_ACCOUNT);
    expect(without.summary).not.toHaveProperty('orphanParentsCopied');
  });

  it('fails when the one record it was asked for is refused, though the parent it brought along went in', async () => {
    const { names, summary } = await clone(
      graphOf('Assignment__c', 'Project__c'),
      {
        ...BRINGING,
        rootRecordId: 'a0J000000000001AAA',
        rootObjectApiName: 'Assignment__c',
        objectSoqlFilters: { Account: "Name = 'none'", Project__c: "Name = 'none'" },
      },
      { refuses: (object) => object === 'Assignment__c' },
    );

    expect(names('Project__c')).toEqual(['P1']);
    expect(summary.orphanParentsCopied).toContainEqual({ objectApiName: 'Project__c', rows: 1 });
    expect(summary.failedCount).toBe(1);
    expect(finishedRunStatus(summary)).toBe('failure');
  });

  it('tells its gate of them, and a dry run counts what the gate counted', async () => {
    let told: ReturnType<typeof writePlanOf> | undefined;
    const { summary, inserted } = await clone(GRAPH(), {
      ...BRINGING,
      dryRun: true,
      beforeWrite: async ({ objects }) => {
        told = writePlanOf(objects);
      },
    });

    expect(inserted).toEqual({});
    expect(told?.objects.map(({ objectApiName, rows }) => [objectApiName, rows])).toEqual([
      ['Assignment__c', 2],
      ['Project__c', 2],
      ['Account', 1],
    ]);
    expect(told?.totalRows).toBe(5);
    expect(summary.wouldInsertCount).toBe(5);
    expect(summary.successCount).toBe(0);
    expect(summary.orphanParentsCopied).toEqual([{ objectApiName: 'Project__c', rows: 2 }]);
  });

  it('tells its gate of no more of them than the run copies', async () => {
    let rows = 0;
    const { names, summary } = await clone(GRAPH(), {
      ...BRINGING,
      maxOrphanParentExpansions: 1,
      beforeWrite: async ({ objects }) => {
        rows = writePlanOf(objects).totalRows;
      },
    });

    expect(rows).toBe(4);
    expect(names('Project__c')).toEqual(['P1']);
    expect(summary.orphanParentsCopied).toEqual([{ objectApiName: 'Project__c', rows: 1 }]);
  });
});

describe('ForgeExecutor, a parent brought only for records that do not go in', () => {
  /** The account's assignments name projects no node of the graph holds: read by id for them. */
  const OUTSIDE = () => graphOf('Account', 'Assignment__c');
  /** Both parents of an assignment kept out by the filters: Auto-fetch parents copies them. */
  const BOTH_FETCHED: ExecuteOptions = {
    rootRecordId: 'a0J000000000001AAA',
    rootObjectApiName: 'Assignment__c',
    objectSoqlFilters: { Account: "Name = 'none'", Project__c: "Name = 'none'" },
    expandOrphanParents: true,
  };
  const RELATIONS = () => graphOf('Account', 'AccountContactRelation');
  /** The account's own contact, and the contact of another account, each named by a relation alone. */
  const FETCHED_CONTACTS: ExecuteOptions = {
    ...FROM_THE_ACCOUNT,
    objectSoqlFilters: { Contact: "Name = 'none'" },
    expandOrphanParents: true,
  };

  it('does not write the projects of assignments whose account the target refused, and says why', async () => {
    const { names, notes, summary, said } = await clone(OUTSIDE(), FROM_THE_ACCOUNT, {
      refuses: (object) => object === 'Account',
    });

    expect(names('Project__c')).toEqual([]);
    expect(notes('Project__c')).toEqual([
      'Not written: read for the Assignment__c records that cannot be written without it, and ' +
        'none of them goes in: it would stand in the target for nothing. Their own lines say why.',
    ]);
    // The assignments wait for the account alone: no project is blamed for them.
    expect(notes('Assignment__c')).toEqual([
      'Not written: its records cannot be written without Account, which failed in this run.',
    ]);
    expect(said).toContain(
      'Completed Project__c: 0 succeeded, 2 failed, 2 of them held back, the records that need ' +
        'them not going in, 2 read by id for the Assignment__c records that cannot be written ' +
        'without them',
    );
    expect(summary.successCount).toBe(0);
    expect(summary.failedCount).toBe(5);
    expect(summary).not.toHaveProperty('parentsLeftAlone');
    // Two projects in the target told a job that part of the clone was there.
    expect(finishedRunStatus(summary)).toBe('failure');
  });

  it('writes the project another record that goes in needs too', async () => {
    const { names, summary } = await clone(
      OUTSIDE(),
      {
        rootObjectApiName: 'Account',
        roots: { objectApiName: 'Account', ids: [ACCOUNT_A, ACCOUNT_B], cap: 200 },
      },
      { refuses: (object, row) => object === 'Account' && row['Name'] === 'A' },
    );

    expect(names('Project__c')).toEqual(['P1']);
    expect(names('Assignment__c')).toEqual(['J3']);
    expect(summary).not.toHaveProperty('parentsLeftAlone');
  });

  it('does not write the contact of another account for the role of a deal the target refused', async () => {
    const { names } = await clone(DEAL_GRAPH(), FROM_THE_DEAL, {
      refuses: (object) => object === 'Opportunity',
    });

    // The account's own contact, read under it, goes with it.
    expect(names('Contact')).toEqual(['own']);
  });

  it('writes the contact a case that goes in names, though the role it was read for does not', async () => {
    const tables = sourceRows();
    tables.Case.push({
      Id: '500000000000002AAA',
      Subject: 'case of the deal',
      ContactId: PARTNER,
      AccountId: ACCOUNT_A,
    });
    FIELDS.Case.push(lookup('AccountId', 'Account'));
    try {
      const { names } = await clone(DEAL_GRAPH(), FROM_THE_DEAL, {
        tables,
        refuses: (object) => object === 'Opportunity',
      });
      expect(names('Case')).toEqual(['case of the deal']);
      expect(names('Contact')).toEqual(['own', 'partner']);
    } finally {
      FIELDS.Case.pop();
    }
  });

  it.each([
    ['read by id for the relation', FROM_THE_ACCOUNT],
    ['copied by Auto-fetch parents', FETCHED_CONTACTS],
  ])(
    'does not write a contact %s when the target would refuse the relation, its account outside the clone',
    async (_how, options) => {
      for (const dryRun of [false, true]) {
        const { names, notes, summary, said } = await clone(RELATIONS(), { ...options, dryRun });

        if (!dryRun) {
          expect(names('Contact')).toEqual(['own']);
          expect(names('AccountContactRelation')).toEqual(['R1']);
        }
        expect(notes('AccountContactRelation')).toEqual([
          'Not written: its contact is outside the clone and so is the account of that contact, ' +
            'and the target refuses the relation of a contact without an account ' +
            "(INVALID_CROSS_REFERENCE_KEY: You can't associate a private contact with an " +
            'account): the contact is not written for it. Add its Account to the clone: ' +
            `${ACCOUNT_B}.`,
        ]);
        // The contact's own relation is the platform's: linked, or said so.
        expect(said.join('\n')).toMatch(
          /AccountContactRelation: .*, 1 failed, 1 of them held back/,
        );
        expect(dryRun ? summary.wouldInsertCount : summary.successCount).toBe(dryRun ? 2 : 3);
        expect(summary).not.toHaveProperty('parentsLeftAlone');
      }
    },
  );

  it('sends the contact the target may hold already, and names it when it stays there alone', async () => {
    const { names, given, summary } = await clone(RELATIONS(), FETCHED_CONTACTS, {
      inTarget: (soql) =>
        soql.includes('FROM Contact') && soql.includes("'Partner'")
          ? [{ Id: '003T00000000009AAA', LastName: 'PARTNER' }]
          : [],
    });

    expect(names('Contact')).toEqual(['own', 'partner']);
    expect(names('AccountContactRelation')).toEqual(['R1']);
    expect(summary.parentsLeftAlone).toEqual([
      { objectApiName: 'Contact', rows: 1, ids: [given['partner']] },
    ]);
  });

  it('copies no parent of a record whose other missing parent the target refused', async () => {
    const { names, summary } = await clone(
      graphOf('Assignment__c', 'Account', 'Project__c'),
      BOTH_FETCHED,
      { refuses: (object) => object === 'Account' },
    );

    expect(names('Account')).toEqual(['A']);
    expect(names('Project__c')).toEqual([]);
    expect(summary).not.toHaveProperty('orphanParentsCopied');
    expect(summary).not.toHaveProperty('parentsLeftAlone');
  });

  it('names the parents that went in before the record they were copied for was refused', async () => {
    const graph = graphOf('Assignment__c', 'Account', 'Project__c');
    const refused = await clone(graph, BOTH_FETCHED, {
      refuses: (object) => object === 'Assignment__c',
    });
    expect(refused.summary.parentsLeftAlone).toEqual([
      { objectApiName: 'Account', rows: 1, ids: [refused.given['A']] },
      { objectApiName: 'Project__c', rows: 1, ids: [refused.given['P1']] },
    ]);

    const late = await clone(graph, BOTH_FETCHED, {
      refuses: (object) => object === 'Project__c',
    });
    expect(late.summary.parentsLeftAlone).toEqual([
      { objectApiName: 'Account', rows: 1, ids: [late.given['A']] },
    ]);

    const through = await clone(graph, BOTH_FETCHED);
    expect(through.names('Assignment__c')).toEqual(['J1']);
    expect(through.summary).not.toHaveProperty('parentsLeftAlone');
  });

  it('copies no parent for a lookup left out of the write', async () => {
    const { names, summary } = await clone(graphOf('Assignment__c', 'Account', 'Project__c'), {
      ...BOTH_FETCHED,
      fieldExclusions: { Assignment__c: ['Project__c'] },
    });

    expect(names('Account')).toEqual(['A']);
    expect(names('Project__c')).toEqual([]);
    expect(summary.orphanParentsCopied).toEqual([{ objectApiName: 'Account', rows: 1 }]);
  });

  it('copies both missing parents of a record within its cap, or neither', async () => {
    const { names, summary } = await clone(graphOf('Assignment__c', 'Account', 'Project__c'), {
      ...BOTH_FETCHED,
      maxOrphanParentExpansions: 1,
    });

    expect(names('Account')).toEqual([]);
    expect(names('Project__c')).toEqual([]);
    expect(summary.orphanParentsCapped).toEqual({
      cap: 1,
      notCopied: 2,
      objects: ['Account', 'Project__c'],
    });
  });
});

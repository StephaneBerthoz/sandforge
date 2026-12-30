import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./sfSession.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./sfSession.js')>();
  return { ...actual, loadOrg: vi.fn(actual.loadOrg), makeConn: vi.fn(actual.makeConn) };
});
const readAutomation = vi.hoisted(() => vi.fn());
vi.mock('./sandforge-clone.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./sandforge-clone.js')>()),
  targetAutomationReader: () => ({ read: readAutomation }),
}));

import { loadOrg, makeConn } from './sfSession.js';
import { main } from './sandforge-autopilot';
import { fitConnection, fitOrg } from '../src/test/fitOrg';
import { describeOf, type LargeOrgField, type LargeOrgRow } from '../src/test/largeOrg';

/*
 * A target whose restricted lists do not hold what the source's records do: a
 * plan said nothing of it, and its run was refused every such record.
 */

const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const ROWS: Record<string, LargeOrgRow[]> = {
  Account: [
    { Id: id('001', 1), Name: 'One', Tier__c: 'Gone' },
    { Id: id('001', 2), Name: 'Two', Tier__c: 'Kept' },
  ],
  Contact: [
    { Id: id('003', 1), Name: 'Of One', AccountId: id('001', 1), Mood__c: 'Gone' },
    { Id: id('003', 2), Name: 'Of Two', AccountId: id('001', 2), Mood__c: 'Gone' },
  ],
};

/** The second contact names no account: it goes in whatever becomes of the other's. */
const ONE_ALONE: typeof ROWS = {
  ...ROWS,
  Contact: ROWS['Contact'].map((row, n) => (n === 1 ? { ...row, AccountId: null } : row)),
};

/** A restricted list, as each org describes it. */
const list = (name: string, values: string[], nillable = true) =>
  ({
    name,
    label: name,
    type: 'picklist',
    referenceTo: [],
    relationshipName: null,
    nillable,
    createable: true,
    updateable: true,
    unique: false,
    externalId: false,
    cascadeDelete: false,
    defaultValue: null,
    restrictedPicklist: true,
    picklistValues: values.map((value) => ({ value, active: true, label: value })),
  }) as LargeOrgField;

const argv = (...rest: string[]) =>
  ['node', 'sandforge-autopilot.ts', '--source', 'SRC', '--target', 'TGT'].concat(
    ['--object', 'Contact'],
    rest,
  );

/**
 * The two orgs, the target requiring a tier when `tierRequired`, of a list
 * that holds `tiers`: it refuses what its lists do not hold.
 */
function orgs(tierRequired: boolean, tiers: string[] = ['Kept'], rows = ROWS) {
  const inSource = fitOrg(rows);
  inSource.objects.get('Account')?.fields.push(list('Tier__c', ['Gone', 'Kept']));
  inSource.objects.get('Contact')?.fields.push(list('Mood__c', ['Gone']));
  const inTarget = fitOrg({});
  inTarget.objects.get('Account')?.fields.push(list('Tier__c', tiers, !tierRequired));
  inTarget.objects.get('Contact')?.fields.push(list('Mood__c', []));
  const source = fitConnection(inSource);
  const target = fitConnection(inTarget);
  let next = 0;
  const refused = (statusCode: string, field: string) => ({
    success: false,
    errors: [{ statusCode, message: field, fields: [field] }],
  });
  const targetConn = {
    ...target.conn,
    query: async (soql: string) =>
      soql.includes('FROM Organization')
        ? { records: [{ Id: '00D000000000001AAA', IsSandbox: true }], totalSize: 1, done: true }
        : target.conn.query(soql),
    request: vi.fn(async () => ({
      DataStorageMB: { Max: 200, Remaining: 150 },
      DailyApiRequests: { Max: 15_000, Remaining: 14_000 },
    })),
    sobject: (name: string) => ({
      describe: async () => describeOf(inTarget, name),
      create: async (records: Array<Record<string, unknown>>) =>
        records.map((record) => {
          if (tierRequired && name === 'Account' && !record['Tier__c']) {
            return refused('REQUIRED_FIELD_MISSING', 'Tier__c');
          }
          const tier = record['Tier__c'];
          if (record['Mood__c'] === 'Gone' || (tier && !tiers.includes(String(tier)))) {
            return refused('INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST', 'Tier__c');
          }
          return { id: id('zzz', ++next), success: true, errors: [] };
        }),
      update: async (records: Array<{ Id: string }>) =>
        records.map((record) => ({ id: record.Id, success: true, errors: [] })),
    }),
  };
  vi.mocked(loadOrg).mockImplementation(async (alias) => ({
    alias,
    username: `${alias}@example.invalid`,
    accessToken: 'token',
    instanceUrl: 'https://example.invalid',
  }));
  vi.mocked(makeConn).mockImplementation(
    (session) => (session.alias === 'SRC' ? source.conn : targetConn) as never,
  );
}

const change = (objectApiName: string, field: string, rows: number) => ({
  objectApiName,
  field,
  reason: 'not-in-target',
  values: ['Gone'],
  rows,
});

describe('sandforge-autopilot — the picklist values the target does not take', () => {
  let out: string[];

  beforeEach(() => {
    out = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      out.push(String(chunk));
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    readAutomation.mockReset();
    readAutomation.mockResolvedValue({
      objectsRead: ['Contact'],
      objects: [],
      unread: [],
      conditionsNotRead: 0,
      conditionsBound: 25,
      requests: 4,
    });
  });

  afterEach(() => {
    process.exitCode = undefined;
    vi.restoreAllMocks();
  });

  const printed = async (...rest: string[]) => {
    out = [];
    await main(argv(...rest));
    return out.join('');
  };

  it('says them in the dry run by field with their count, as the run then does', async () => {
    orgs(false);

    const plan = JSON.parse(await printed('--dry-run', '--json'));
    expect(plan.picklistValues).toEqual({
      changes: [change('Account', 'Tier__c', 1), change('Contact', 'Mood__c', 2)],
    });
    expect(plan).not.toHaveProperty('requiredInTarget');

    const { result } = JSON.parse(await printed('--json'));
    expect(result).toMatchObject({ totalSuccess: 4, totalFailure: 0 });
    expect(result.objectOutcomes.Account.picklistValuesChanged).toEqual(
      plan.picklistValues.changes.slice(0, 1),
    );
    expect(result.objectOutcomes.Contact.picklistValuesChanged).toEqual(
      plan.picklistValues.changes.slice(1),
    );
  });

  it('says the first value of the list a required field goes in with, and the run writes every record', async () => {
    orgs(true, ['Kept', 'Other']);

    const plan = JSON.parse(await printed('--dry-run', '--json'));
    const replaced = { replacedBy: 'Kept', replacement: 'first' };
    expect(plan.picklistValues.changes).toEqual([
      { ...change('Account', 'Tier__c', 1), ...replaced },
      change('Contact', 'Mood__c', 2),
    ]);
    expect(plan).not.toHaveProperty('requiredInTarget');

    const { result } = JSON.parse(await printed('--json'));
    expect(result).toMatchObject({ totalSuccess: 4, totalFailure: 0 });
    expect(result.objectOutcomes.Account.picklistValuesChanged).toEqual(
      plan.picklistValues.changes.slice(0, 1),
    );

    const said =
      'Tier__c on 1 row: "Gone" not a value of the field in the target, replaced by "Kept", ' +
      'the first value of its list: the field is required and has no default there';
    expect(await printed('--dry-run')).toContain(`  Account.${said}`);
    expect(await printed()).toContain(`picklist values not written as read: ${said}`);
  });

  it('announces refused the record whose required field it leaves without, and those under it, as the run refuses them', async () => {
    orgs(true, [], ONE_ALONE);

    const plan = JSON.parse(await printed('--dry-run', '--json'));
    expect(plan.requiredInTarget).toEqual({
      fields: [
        {
          objectApiName: 'Account',
          field: 'Tier__c',
          type: 'picklist',
          reason: 'valueNotInTarget',
          records: 1,
        },
      ],
      heldBack: [
        { objectApiName: 'Account', records: 1 },
        { objectApiName: 'Contact', records: 1, under: ['Account'] },
      ],
    });

    const { result } = JSON.parse(await printed('--json'));
    expect(result.objectOutcomes.Account).toMatchObject({ written: 0, failed: 1 });
    expect(result.objectOutcomes.Contact).toMatchObject({ written: 1, failed: 1 });
  });

  it('says it in the lines of the plan and of the run, with what keeps the records', async () => {
    orgs(true, [], ONE_ALONE);

    const plan = await printed('--dry-run');
    expect(plan).toContain(
      '  Account.Tier__c (picklist): the records hold a value its list does not take there, on 1 record\n',
    );
    expect(plan).toContain('add to its list the values it does not take');
    expect(plan).toContain(
      'picklist values TGT does not take, which the run does not write as read:\n' +
        '  Account.Tier__c on 1 row: "Gone" not a value of the field in the target, left out\n',
    );
    expect(plan).toContain('or their lists take the values they do not.');

    const run = await printed();
    expect(run).toContain('REQUIRED_FIELD_MISSING [Tier__c] x1: Tier__c (the run left out');
  });

  it('names both ways to keep them when a record leaves the field empty beside one whose value is not taken', async () => {
    orgs(true, [], {
      Account: ROWS['Account'].map((row, n) => (n === 1 ? { ...row, Tier__c: null } : row)),
      Contact: [...ROWS['Contact'], { Id: id('003', 3), Name: 'Alone', AccountId: null }],
    });

    const plan = await printed('--dry-run');
    expect(plan).toContain('and leaves it empty, on up to 1 record\n');
    expect(plan).toContain('there, on 1 record\n');
    expect(plan).toContain(
      'unless the fields TGT requires, named above, are made optional there or filled in the ' +
        'source, or their lists take the values they do not.',
    );
  });
});

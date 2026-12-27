/**
 * "Copy records from another org" into a target whose duplicate rule blocks a
 * record it already holds: the real reader, order and writer between two fake
 * orgs, the target answering a call of several as Salesforce does — the code
 * and the rule's message, never the record it matched.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { BaseMessage, CloneExecutionResult } from '@sandforge/shared';
import { SeedCloneHandler } from './SeedCloneHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({ getJsforceConnection: vi.fn() }));
vi.mock('../../core/common/sforceLimitParser.js', () => ({ checkApiLimits: vi.fn() }));

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { to18 } from '../../core/common/salesforceId.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { duplicateRuleOrg, type DuplicateRuleOrg } from '../../test/duplicateRuleOrg.js';
import { inboundRequest } from '../../test/mockFactories.js';

type Row = Record<string, unknown>;

const field = (name: string, type = 'string', more: Row = {}): Row => ({
  name,
  type,
  createable: name !== 'Id',
  updateable: name !== 'Id',
  nillable: true,
  queryable: true,
  ...more,
});

const FIELDS: Readonly<Record<string, Row[]>> = {
  Account: [field('Id', 'id'), field('Name'), field('Phone', 'phone', { length: 40 })],
  Contact: [
    field('Id', 'id'),
    field('LastName'),
    field('AccountId', 'reference', { referenceTo: ['Account'] }),
  ],
};

const PREFIX: Readonly<Record<string, string>> = { Account: '001', Contact: '003' };

const TWIN = '001S00000000001AAA';
const OTHER = '001S00000000002AAA';

/** Two accounts, the first one the target holds, each with a contact. */
const ROWS: Readonly<Record<string, Row[]>> = {
  Account: [
    { Id: TWIN, Name: 'Twin of the target', Phone: '+33 1 42 68 53 00' },
    { Id: OTHER, Name: 'Acme', Phone: '+33 1 42 68 53 01' },
  ],
  Contact: [
    { Id: '003S00000000001AAA', LastName: 'Under the twin', AccountId: TWIN },
    { Id: '003S00000000002AAA', LastName: 'Under Acme', AccountId: OTHER },
  ],
};

/** The account the target holds, which its rule matches the twin to. */
const HELD = to18('001T00000000009');

const answerOf = (records: Row[]) => ({ records, totalSize: records.length, done: true });

/** What both orgs answer: the describes, and the rows a SELECT or a COUNT() reads of `rows`. */
const reads = (rows: Readonly<Record<string, Row[]>>) => ({
  describe: vi.fn(async (name: string) => ({
    name,
    keyPrefix: PREFIX[name],
    fields: FIELDS[name] ?? [],
    recordTypeInfos: [],
  })),
  query: vi.fn(async (soql: string) => {
    const [, asked = '', from = ''] = /^SELECT (.*?) FROM (\w+)/.exec(soql) ?? [];
    const held = rows[from] ?? [];
    if (asked === 'COUNT()') return { records: [], totalSize: held.length, done: true };
    return answerOf(
      held.map((row) =>
        Object.fromEntries(asked.split(', ').map((column) => [column, row[column] ?? null])),
      ),
    );
  }),
  identity: vi.fn(async () => ({ user_id: '005T00000000001AAA' })),
  limitInfo: undefined,
});

function deps(): HandlerDeps {
  let n = 0;
  return {
    log: vi.fn(),
    broker: { postToWebview: vi.fn() },
    stateSync: {},
    orgManager: { getOrg: vi.fn() },
    orgRegistry: {},
    configStore: { get: vi.fn().mockReturnValue(undefined), set: vi.fn() },
    secretVault: {},
    authProvider: {},
    sfdxBridge: {},
    infraServices: {
      productionGuard: new ProductionGuard({ requestRunConfirmation: async () => true }),
    },
    nextId: () => String(++n),
  } as unknown as HandlerDeps;
}

/** Clones the accounts and their contacts into `target`, and what the clone answered of each object. */
async function clone(target: DuplicateRuleOrg, more: { keepContactPoints?: boolean } = {}) {
  const source = reads(ROWS);
  const into = { ...target.connection, ...reads({}) };
  vi.mocked(getJsforceConnection).mockImplementation((async (id: string) =>
    id === 'src-org' ? source : into) as unknown as typeof getJsforceConnection);
  const handlerDeps = deps();
  const handler = new SeedCloneHandler(handlerDeps);
  const payload = {
    sourceOrgId: 'src-org',
    targetOrgId: 'tgt-org',
    objects: [{ objectApiName: 'Account' }, { objectApiName: 'Contact' }],
    previewId: 'msg-seed:clone:preview',
    ...more,
  };
  for (const type of ['seed:clone:preview', 'seed:clone:execute']) {
    await handler.handle(
      inboundRequest({ id: `msg-${type}`, type, timestamp: 1, payload } as BaseMessage),
    );
  }
  const answers = vi
    .mocked(handlerDeps.broker.postToWebview)
    .mock.calls.map(([posted]) => posted as unknown as { type: string; payload: unknown });
  const answered = answers.find((posted) => posted.type === 'seed:clone:execute:response');
  if (!answered) throw new Error(`the clone gave no result: ${JSON.stringify(answers.at(-1))}`);
  const result = answered.payload as CloneExecutionResult;
  return {
    result,
    of: (name: string) => result.objectResults.find((object) => object.objectApiName === name),
    /** The rows of `name` the target was sent, a call at a time. */
    sent: (name: string) => target.rest.filter((call) => call.object === name),
  };
}

describe('a clone into a target whose duplicate rule blocks a record it holds', () => {
  beforeEach(() => vi.clearAllMocks());

  it('links the record the rule refused to the one the target holds, and its contact goes in under it', async () => {
    const run = await clone(duplicateRuleOrg({ blocks: true, twinOf: HELD }));

    expect(run.result.status).toBe('success');
    expect(run.of('Account')).toMatchObject({ insertedCount: 1, linkedCount: 1, failedCount: 0 });
    // The two in one call, which names no record; then the twin on its own, which does.
    expect(run.sent('Account').map((call) => [call.rows.length, call.alone === true])).toEqual([
      [2, false],
      [1, true],
    ]);
    const contacts = run.sent('Contact').flatMap((call) => call.rows);
    expect(contacts.find((row) => row['LastName'] === 'Under the twin')).toMatchObject({
      AccountId: HELD,
    });
    expect(run.of('Contact')).toMatchObject({ insertedCount: 2, failedCount: 0 });
  });

  it('links nothing by a number the clone drew, and says how to have the record linked', async () => {
    const run = await clone(duplicateRuleOrg({ blocks: true, twinOf: HELD, compares: ['Phone'] }));

    expect(run.of('Account')).toMatchObject({ insertedCount: 1, linkedCount: 0, failedCount: 1 });
    const [refused] = run.of('Account')?.errors ?? [];
    expect(refused).toMatchObject({ sourceId: TWIN });
    expect(refused?.message).toMatch(
      /the rule matched this one on Phone, not written as the source/,
    );
    expect(refused?.message).toContain('tick Keep emails and phone numbers as they are');
    expect(refused?.message).not.toContain('--keep-contact-points');
  });

  it('links it by that number once the emails and phone numbers are kept, as the refusal says', async () => {
    const run = await clone(duplicateRuleOrg({ blocks: true, twinOf: HELD, compares: ['Phone'] }), {
      keepContactPoints: true,
    });

    expect(run.of('Account')).toMatchObject({ insertedCount: 1, linkedCount: 1, failedCount: 0 });
  });
});

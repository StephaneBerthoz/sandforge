/**
 * A CSV import of relations of contacts with accounts, into an org with
 * Contacts to Multiple Accounts: it holds the relation of each contact with
 * its own account already, and refuses the file's. An import inserts, and
 * updates no record it finds: the row is counted failed, with what the org
 * answered, and the relation stays as it was.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BaseMessage } from '@sandforge/shared';
import { SeedCsvHandler } from './SeedCsvHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({ getJsforceConnection: vi.fn() }));
vi.mock('../../core/common/sforceLimitParser.js', () => ({ checkApiLimits: vi.fn() }));

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { nodeSeedRunCreations } from '../../modules/seed/SeedRunCreations.js';
import { inboundRequest } from '../../test/mockFactories.js';

const RELATION = 'AccountContactRelation';
const OWN = '001T00000000001AAA';
const OTHER = '001T00000000002AAA';
const CONTACT = '003T00000000001AAA';
const REFUSED = 'This contact already has a relationship with this account.';

describe('a CSV import of relations of contacts with accounts', () => {
  let storage: string;
  /** The relations the org holds: the one it made with the contact, active and with no role. */
  let relations: Array<Record<string, unknown>>;
  const update = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    storage = mkdtempSync(join(tmpdir(), 'sandforge-csv-relations-'));
    relations = [{ AccountId: OWN, ContactId: CONTACT, IsActive: true, Roles: null }];
  });
  afterEach(() => {
    rmSync(storage, { recursive: true, force: true });
  });

  async function run(rows: Array<Record<string, string>>): Promise<Record<string, unknown>> {
    vi.mocked(getJsforceConnection).mockResolvedValue({
      describe: vi.fn(async () => ({ fields: [{ name: 'Roles', type: 'multipicklist' }] })),
      sobject: () => ({
        create: async (sent: Array<Record<string, unknown>>) =>
          sent.map((row) => {
            const beside = relations.some(
              (held) =>
                held['AccountId'] === row['AccountId'] && held['ContactId'] === row['ContactId'],
            );
            if (beside) {
              return {
                success: false,
                errors: [{ statusCode: 'DUPLICATE_VALUE', message: REFUSED, fields: [] }],
              };
            }
            relations.push({ ...row });
            return { id: '07kT00000000001AAA', success: true, errors: [] };
          }),
        update,
      }),
      identity: vi.fn(async () => ({ user_id: '005T00000000001AAA' })),
      limitInfo: undefined,
    } as unknown as Awaited<ReturnType<typeof getJsforceConnection>>);
    const posted = vi.fn();
    const handler = new SeedCsvHandler({
      log: vi.fn(),
      broker: { postToWebview: posted },
      orgManager: { getOrg: vi.fn() },
      configStore: { get: vi.fn(), set: vi.fn() },
      infraServices: { productionGuard: new ProductionGuard() },
      nextId: () => 'answer',
    } as unknown as HandlerDeps);
    handler.setTargetAutomation({
      read: async (_orgId, objects) => ({
        objectsRead: [...objects],
        objects: [],
        unread: [],
        conditionsNotRead: 0,
        conditionsBound: 25,
        requests: 1,
      }),
    });
    handler.setRunCreations(nodeSeedRunCreations(storage));
    await handler.handle(
      inboundRequest({
        id: 'import',
        type: 'seed:csv:execute',
        timestamp: Date.now(),
        payload: {
          orgId: 'tgt-org',
          objectApiName: RELATION,
          records: rows,
          columnMappings: ['AccountId', 'ContactId', 'Roles'].map((name) => ({
            csvHeader: name,
            sfFieldApiName: name,
            sfFieldType: name === 'Roles' ? 'multipicklist' : 'reference',
            sfFieldLength: 255,
          })),
        },
      } as BaseMessage),
    );
    const answer = posted.mock.calls
      .map((call) => call[0] as BaseMessage & { payload: Record<string, unknown> })
      .find((message) => message.type === 'seed:csv:execute:response');
    if (!answer) throw new Error('the import answered nothing');
    return answer.payload;
  }

  const ofItsAccount = { AccountId: OWN, ContactId: CONTACT, Roles: 'Decision Maker' };
  const ofAnother = { AccountId: OTHER, ContactId: CONTACT, Roles: 'Influencer' };

  it('says the relation the org holds already refused, and leaves it as it was', async () => {
    const answer = await run([ofItsAccount, ofAnother]);

    expect(answer).toMatchObject({ insertedCount: 1, failedCount: 1 });
    expect(answer['errors']).toEqual([expect.stringContaining(REFUSED)]);
    expect(update).not.toHaveBeenCalled();
    expect(relations[0]).toMatchObject({ IsActive: true, Roles: null });
  });

  it('refuses none once the file leaves those relations out', async () => {
    const answer = await run([ofAnother]);

    expect(answer).toMatchObject({ insertedCount: 1, failedCount: 0, errors: [] });
    expect(relations.map((relation) => relation['Roles'])).toEqual([null, 'Influencer']);
  });
});

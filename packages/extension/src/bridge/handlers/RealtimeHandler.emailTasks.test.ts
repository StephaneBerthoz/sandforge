/**
 * An email of the source replicated into a target that takes it with the task
 * it names, whether it holds that task or not: named in vain, nobody could
 * delete the email again, nor its case.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
  connectionAnnouncing: vi.fn(),
  sessionRefusedOn: vi.fn(),
}));

import type { SyncObjectConfig } from '@sandforge/shared';
import {
  connectionAnnouncing,
  getJsforceConnection,
} from '../../core/connection/ConnectionHelper.js';
import { clearDescribeCache } from '../../core/connection/describeCache.js';
import { EmailTarget } from '../../test/emailTarget.js';
import { CASE, TASK_OF_KIM, tiedEmail } from '../../test/tiedEmail.js';
import type { HandlerDeps } from './HandlerTypes';
import { liveOrgAccess } from './RealtimeHandler';

const EMAILS: SyncObjectConfig = {
  objectApiName: 'EmailMessage',
  operation: 'insert',
  fieldMappings: [],
  transformRules: [],
  excludedFields: [],
  addOnFields: [],
  batchSize: 200,
  insertOrder: 0,
};

const field = (name: string, referenceTo: string[] = []) => ({
  name,
  type: referenceTo.length > 0 ? 'reference' : 'string',
  createable: true,
  updateable: true,
  nillable: true,
  referenceTo,
});

/** The session's write of the email of `tiedEmail` into `target`, twice when `again`, and the statements it asked it. */
async function replicated(
  target: EmailTarget,
  tasks = target.tables['Task'],
  { more = {}, again = false }: { more?: Record<string, unknown>; again?: boolean } = {},
) {
  const asked: Array<{ soql: string; scanAll: boolean }> = [];
  const describeGlobal = vi.fn(async () => ({
    sobjects: [
      { name: 'Lot__c', keyPrefix: 'a0L' },
      { name: 'Visit__c', keyPrefix: 'a0V' },
    ],
  }));
  const connection = {
    instanceUrl: 'https://target.example.invalid',
    request: async () => ({}),
    query: async (soql: string, options?: { scanAll?: boolean }) => {
      asked.push({ soql, scanAll: options?.scanAll === true });
      if (/ FROM Task /.test(soql)) return { records: options?.scanAll ? tasks : [], done: true };
      return { records: / FROM Case /.test(soql) ? [{ Id: CASE }] : [], done: true };
    },
    describe: async () => ({
      name: 'EmailMessage',
      createable: true,
      updateable: true,
      fields: [
        field('Subject'),
        field('FromAddress'),
        field('ToAddress'),
        field('CcAddress'),
        field('ParentId', ['Case']),
        field('ActivityId', ['Task']),
        field('RelatedToId', ['Account', 'Lot__c', 'Visit__c']),
      ],
    }),
    describeGlobal,
    soap: { getServerTimestamp: async () => ({ timestamp: new Date().toISOString() }) },
    sobject: () => ({
      create: async (rows: Record<string, unknown>[]) => target.insert('EmailMessage', rows),
    }),
  } as unknown as Awaited<ReturnType<typeof getJsforceConnection>>;
  vi.mocked(getJsforceConnection).mockResolvedValue(connection);
  vi.mocked(connectionAnnouncing).mockResolvedValue(connection);
  const deps = {
    log: () => undefined,
    configStore: { get: () => undefined },
  } as unknown as HandlerDeps;
  const [email] = tiedEmail()['EmailMessage'];
  const write = liveOrgAccess(deps).writer('org-target');
  const answer = await write(EMAILS, [{ ...email, ...more }]);
  if (again) await write(EMAILS, [{ ...email, ...more }]);
  return { answer, asked, describeGlobal };
}

describe('RealtimeHandler — an email that names a task', () => {
  beforeEach(() => {
    clearDescribeCache();
  });

  it('goes without the task the target holds no copy of, and says so', async () => {
    const target = new EmailTarget();

    const { answer } = await replicated(target);

    expect(target.beyondDelete()).toEqual([]);
    expect(target.sent['EmailMessage'][0]).toMatchObject({ ParentId: CASE });
    expect(target.sent['EmailMessage'][0]).not.toHaveProperty('ActivityId');
    expect(answer.outcomes).toMatchObject([{ success: true, leftOut: [{ field: 'ActivityId' }] }]);
  });

  it('keeps the one the target holds under the same id, archived or not', async () => {
    const target = new EmailTarget();

    const { asked } = await replicated(target, [{ Id: TASK_OF_KIM }]);

    expect(target.sent['EmailMessage'][0]).toMatchObject({ ActivityId: TASK_OF_KIM });
    expect(asked.filter(({ soql }) => / FROM Task /.test(soql))).toEqual([
      expect.objectContaining({ scanAll: true }),
    ]);
  });

  it('is asked of the custom object it is related to alone, which the target’s list of its objects tells, read once a session', async () => {
    const target = new EmailTarget();
    const VISIT = 'a0V000000000001AAA';

    const { asked, describeGlobal } = await replicated(target, [], {
      more: { RelatedToId: VISIT },
      again: true,
    });

    expect(asked.filter(({ soql }) => /__c /.test(soql)).map(({ soql }) => soql)).toEqual(
      Array(2).fill(`SELECT Id FROM Visit__c WHERE Id IN ('${VISIT}')`),
    );
    expect(describeGlobal).toHaveBeenCalledTimes(1);
    expect(target.sent['EmailMessage'][0]).not.toHaveProperty('RelatedToId');
  });
});

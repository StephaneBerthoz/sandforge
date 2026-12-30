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

/** The session's write of the email of `tiedEmail` into `target`, and the statements it asked it. */
async function replicated(target: EmailTarget, tasks = target.tables['Task']) {
  const asked: Array<{ soql: string; scanAll: boolean }> = [];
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
      ],
    }),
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
  const answer = await liveOrgAccess(deps).writer('org-target')(EMAILS, [email]);
  return { answer, asked };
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
});

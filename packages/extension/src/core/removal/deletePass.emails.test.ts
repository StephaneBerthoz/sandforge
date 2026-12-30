/**
 * A pass over emails one of which names a task of another org: the org refuses
 * every record of its call, and the case it is on, with nothing but
 * `UNKNOWN_EXCEPTION`. The others go, and what stays names that email.
 */
import { describe, expect, it, vi } from 'vitest';

import { MemoryRestoreOrg } from '../../test/memoryRestoreOrg.js';
import { limitSplitting } from '../common/governorLimit.js';
import type { BulkDeleteAnswer } from './deleteRecords.js';
import { deletePass, type PassRecords } from './deletePass.js';
import { emailNobodyDeletes } from './undeletableEmails.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const email = (n: number): string => fakeId('02s', n);
const task = (n: number): string => fakeId('00T', n);
const CASES = [fakeId('500', 1), fakeId('500', 2)];
const EMAILS = [1, 2, 3, 4].map(email);
/** The email whose task is of another org, on the first case. */
const BEYOND = EMAILS[1];

/** The cases and their emails, a call or a job that would delete {@link BEYOND} refused whole. */
class RefusingOrg extends MemoryRestoreOrg {
  readonly calls: Array<[how: 'rest' | 'job', objectApiName: string, ids: string[]]> = [];

  constructor() {
    super({
      Case: [{ childSObject: 'EmailMessage', field: 'ParentId', cascadeDelete: true }],
    });
    for (const Id of CASES) this.add('Case', { Id });
    EMAILS.forEach((Id, at) => {
      if (Id !== BEYOND) this.add('Task', { Id: task(at) });
      this.add('EmailMessage', { Id, ParentId: CASES[at === 1 ? 0 : 1], ActivityId: task(at) });
    });
  }

  private async answered(objectApiName: string, ids: readonly string[]) {
    if (ids.includes(BEYOND) || ids.includes(CASES[0])) {
      const refusal = {
        statusCode: 'UNKNOWN_EXCEPTION',
        message: 'An unknown exception has occurred.',
      };
      return ids.map(() => ({ success: false, errors: [refusal] }));
    }
    return (await super.destroy(objectApiName, [...ids])) as Array<{
      success: boolean;
      errors?: Array<{ statusCode: string; message: string }>;
    }>;
  }

  override async destroy(objectApiName: string, ids: string[]): Promise<unknown> {
    this.calls.push(['rest', objectApiName, ids]);
    return this.answered(objectApiName, ids);
  }

  async bulkHardDestroy(objectApiName: string, ids: readonly string[]): Promise<BulkDeleteAnswer> {
    this.calls.push(['job', objectApiName, [...ids]]);
    const rows = (await this.answered(objectApiName, ids)).map(({ success, errors }) =>
      success
        ? { success: true as const }
        : {
            success: false as const,
            error: `${errors?.[0].statusCode}:${errors?.[0].message}:--`,
          },
    );
    return { kind: 'answered', rows, requests: 7 };
  }
}

const pass = (...objects: Array<[string, string[]]>): PassRecords => ({
  objects: objects.map(([objectApiName, ids]) => ({ objectApiName, count: ids.length })),
  pages: async function* (objectApiName) {
    yield objects.find(([name]) => name === objectApiName)?.[1] ?? [];
  },
});

describe('deletePass over emails one of which names a task of another org', () => {
  it('deletes the emails its call had refused, and says of it once why it stays', async () => {
    const org = new RefusingOrg();

    const { objects } = await deletePass(org, pass(['EmailMessage', EMAILS]), { mode: 'recycle' });

    expect(objects).toEqual([
      {
        objectApiName: 'EmailMessage',
        planned: 4,
        deleted: 3,
        gone: 0,
        refused: 1,
        reasons: [emailNobodyDeletes(BEYOND)],
      },
    ]);
    expect(org.calls.map(([, , ids]) => ids)).toEqual([
      EMAILS,
      EMAILS.filter((id) => id !== BEYOND),
      [BEYOND],
    ]);
  });

  it('names that email of the case it is on, and deletes the other case', async () => {
    const org = new RefusingOrg();

    const { objects } = await deletePass(org, pass(['Case', CASES], ['EmailMessage', EMAILS]), {
      mode: 'recycle',
    });

    expect(objects[0]).toMatchObject({
      deleted: 1,
      refused: 1,
      reasons: [emailNobodyDeletes(BEYOND)],
    });
    // Those of the other case went with it.
    expect(objects[1]).toMatchObject({ gone: 3, refused: 1 });
  });

  it('sends the others in one more job when they go for good', async () => {
    const org = new RefusingOrg();

    const { objects } = await deletePass(org, pass(['EmailMessage', EMAILS]), { mode: 'hard' });

    expect(objects[0]).toMatchObject({
      deleted: 3,
      refused: 1,
      reasons: [emailNobodyDeletes(BEYOND)],
    });
    expect(org.calls.map(([how, , ids]) => [how, ids.length])).toEqual([
      ['job', 4],
      ['job', 3],
    ]);
  });

  it('finds the one that holds the rest at the second try where the org says no task', async () => {
    const org = new RefusingOrg();
    org.refuseRead.set('Task', { errorCode: 'INVALID_TYPE', message: 'Task is not supported' });

    const { objects } = await deletePass(org, pass(['EmailMessage', EMAILS]), { mode: 'recycle' });

    expect(objects[0]).toMatchObject({
      deleted: 3,
      refused: 1,
      reasons: ['UNKNOWN_EXCEPTION: An unknown exception has occurred.'],
    });
    expect(org.calls.map(([, , ids]) => ids)).toEqual([
      EMAILS,
      EMAILS,
      EMAILS.slice(0, 2),
      [EMAILS[0]],
      [EMAILS[1]],
      EMAILS.slice(2),
    ]);
  });

  it('sends none smaller once the smaller calls are spent', async () => {
    const org = new RefusingOrg();

    const { objects } = await deletePass(org, pass(['EmailMessage', EMAILS]), {
      mode: 'recycle',
      splitting: limitSplitting(0),
    });

    // The second try sends the others, the email known left out of it.
    expect(objects[0]).toMatchObject({ deleted: 3, refused: 1 });
    expect(org.calls.map(([, , ids]) => ids.length)).toEqual([4, 3]);
  });
});

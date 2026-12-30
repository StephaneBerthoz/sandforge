import { describe, expect, it, vi } from 'vitest';
import {
  MEMORY_ORG_USER,
  MemoryRemovalOrg,
  type MemoryChild,
} from '../../test/memoryRemovalOrg.js';
import { fakeId } from '../../test/sampleSource.js';
import type { DestroyCall, JsforceResult } from '../sync/BulkDataWriter.js';
import type { OrgReader, TargetWrite } from './RealtimeApplier.js';
import { SessionDeletions, type DeletionsRecord } from './sessionDeletions.js';

const CHILDREN: Readonly<Record<string, readonly MemoryChild[]>> = {
  Account: [
    { childSObject: 'Contact', field: 'AccountId', cascadeDelete: true },
    { childSObject: 'AccountContactRelation', field: 'AccountId', cascadeDelete: true },
    { childSObject: 'Case', field: 'AccountId', restrictedDelete: true },
  ],
  Contact: [{ childSObject: 'AccountContactRelation', field: 'ContactId', cascadeDelete: true }],
};

const [A1, A2] = [fakeId('001', 1), fakeId('001', 2)];
const [C1, C2] = [fakeId('003', 1), fakeId('003', 2)];
const K1 = fakeId('500', 1);
const R1 = fakeId('07k', 1);
const COLLEAGUE = fakeId('005', 2);

/** Two accounts, with a contact each, and the session's way of deleting there. */
function deleting(
  objects?: readonly string[],
  { keepRelations }: Pick<DeletionsRecord, 'keepRelations'> = {},
) {
  const org = new MemoryRemovalOrg(CHILDREN);
  org.add('Account', { Id: A1 });
  org.add('Account', { Id: A2 });
  org.add('Contact', { Id: C1, AccountId: A1 });
  org.add('Contact', { Id: C2, AccountId: A2 });
  const reader: OrgReader = {
    query: async (soql) => (await org.query(soql)).records,
    describe: async (name) =>
      (await org.describe(name)) as Awaited<ReturnType<OrgReader['describe']>>,
  };
  const write: TargetWrite = async ({ objectApiName }, records, _points, _leaves, deleting) => {
    const destroy: DestroyCall = async (name, ids) =>
      (await org.destroy(name, [...ids])) as JsforceResult[];
    const answers = await (deleting ? deleting(destroy) : destroy)(
      objectApiName,
      records.map(({ Id }) => String(Id)),
    );
    return {
      outcomes: answers.map(({ success, errors = [] }) => ({
        success,
        errors: errors.map(({ message }) => message),
      })),
      notes: [],
    };
  };
  const said: Array<readonly string[]> = [];
  const lines: string[] = [];
  const deletions = new SessionDeletions({
    target: reader,
    write,
    ...(objects ? { objects } : {}),
    user: async () => MEMORY_ORG_USER,
    note: (notes) => said.push(notes),
    record: {
      stamps: async (_name, ids) => ids.map((id) => ({ id, at: '2026-10-13T09:00:00.000Z' })),
      creations: {
        toDelete: (name, ids) => void lines.push(`toDelete ${name} ${ids.join()}`),
        deleting: async (name, ids) => void lines.push(`deleting ${name} ${ids.join()}`),
        deleteAnswered: () => undefined,
        notComingBack: (name, ids) => void lines.push(`lost ${name} ${ids.join()}`),
      },
      onDeleted: (name, ids) => void (ids.length > 0 && lines.push(`gone ${name} ${ids.join()}`)),
      ...(keepRelations ? { keepRelations } : {}),
    },
  });
  const sent = (): string[] =>
    org.deletes.map(({ objectApiName, ids }) => `${objectApiName} ${ids.join()}`);
  return { org, deletions, said, lines, sent };
}

describe('SessionDeletions', () => {
  it('sends an account without its contact, named before the call that takes it, and answers for both', async () => {
    const { deletions, lines, sent } = deleting();

    const { any, answerOf } = await deletions.send(
      new Map([
        ['Account', [A1]],
        ['Contact', [C1]],
      ]),
    );

    expect(any).toBe(true);
    expect(sent()).toEqual([`Account ${A1}`]);
    expect([A1, C1].map((id) => answerOf(id).success)).toEqual([true, true]);
    expect(lines).toEqual([
      `toDelete Contact ${C1}`,
      `deleting Contact ${C1}`,
      `toDelete Account ${A1}`,
      `gone Account ${A1}`,
      `gone Contact ${C1}`,
    ]);
  });

  it('counts a contact deleted earlier in the session as lost once its account goes', async () => {
    const { deletions, lines, said } = deleting(['Account', 'Contact']);

    await deletions.send(new Map([['Contact', [C1]]]));
    expect(said).toEqual([]);
    await deletions.send(new Map([['Account', [A1]]]));

    expect(lines).toContain(`lost Contact ${C1}`);
    expect(said).toEqual([[expect.stringMatching(/^Contact: 1 record was deleted before/)]]);

    await deletions.send(new Map([['Contact', [C2]]]));
    await deletions.send(new Map([['Account', [A2]]]));

    // Said in full each time, in place of what was said before.
    expect(said.at(-1)).toEqual([expect.stringMatching(/^Contact: 2 records were deleted before/)]);
  });

  it('says the relations of contacts deleted for the org to let an account go', async () => {
    const { org, deletions, said, sent, lines } = deleting();
    org.add('AccountContactRelation', { Id: R1, ContactId: C1, AccountId: A2, IsDirect: false });

    const { answerOf } = await deletions.send(
      new Map([
        ['Account', [A1]],
        ['Contact', [C1]],
      ]),
    );

    expect(answerOf(A1).success).toBe(true);
    expect(sent()).toContain(`AccountContactRelation ${R1}`);
    expect(said).toEqual([
      [
        '1 relation of a contact to another account is gone for good: Salesforce does not restore ' +
          'it from the recycle bin, and the removal of the session cannot make it again, what it ' +
          'held not having been kept.',
      ],
    ]);
    expect(lines).toContain(`lost AccountContactRelation ${R1}`);
  });

  it('remembers what a relation held until the account it led to goes too, an hour after its contact', async () => {
    const kept: unknown[] = [];
    const { org, deletions, said, lines } = deleting(undefined, {
      keepRelations: async (records) => void kept.push(...records),
    });
    org.add('AccountContactRelation', { Id: R1, ContactId: C1, AccountId: A2, IsDirect: false });

    await deletions.send(new Map([['Contact', [C1]]]));

    // It comes back with its contact until then: kept, and nothing said.
    expect(kept).toEqual([{ Id: R1, ContactId: C1, AccountId: A2 }]);
    expect(said).toEqual([]);

    await deletions.send(
      new Map([
        ['Contact', [C2]],
        ['Account', [A2]],
      ]),
    );

    expect(lines).toContain(`lost AccountContactRelation ${R1}`);
    expect(said).toEqual([
      [
        '1 relation of a contact to another account is gone for good: Salesforce does not restore ' +
          'it from the recycle bin. The removal of the session makes it again, with its role and ' +
          'its dates, under a new Id.',
      ],
    ]);
  });

  it('leaves an account someone edited since it was read, and deletes its contact on its own', async () => {
    const { org, deletions, sent } = deleting(['Account', 'Contact']);
    const read = Date.parse('2026-10-13T09:00:00.000Z');
    const edited = '2026-10-13T09:00:04.000Z';
    for (const id of [A1, A2]) org.touch('Account', id, '2026-10-13T09:00:00.000Z');
    org.touch('Contact', C1, '2026-10-13T09:00:00.000Z');
    org.touch('Account', A1, edited);

    const { answerOf, editedAt } = await deletions.send(
      new Map([
        ['Account', [A1, A2]],
        ['Contact', [C1]],
      ]),
      new Map([A1, A2, C1].map((id) => [id, read])),
    );

    expect(sent()).toEqual([`Account ${A2}`, `Contact ${C1}`]);
    expect([A1, A2, C1].map((id) => answerOf(id).success)).toEqual([false, true, true]);
    expect([A1, A2, C1].map((id) => editedAt(id))).toEqual([
      Date.parse(edited),
      undefined,
      undefined,
    ]);
  });

  it('leaves an account someone edits before its case goes, whose delete dates it anew as the session’s user', async () => {
    const { org, deletions, sent } = deleting(['Account', 'Case']);
    const K2 = fakeId('500', 2);
    const at = '2026-10-13T09:00:00.000Z';
    org.datesAbove.set('Case', ['AccountId']);
    org.add('Case', { Id: K1, AccountId: A1 });
    org.add('Case', { Id: K2, AccountId: A2 });
    for (const id of [A1, A2]) org.touch('Account', id, at);
    for (const id of [K1, K2]) org.touch('Case', id, at);
    const query = org.query.bind(org);
    let edited = false;
    org.query = async (soql, options) => {
      if (!edited && soql.includes('LastModifiedDate') && soql.includes(' FROM Case ')) {
        edited = true;
        org.edit('Account', A1, { Name: 'Theirs' }, COLLEAGUE);
      }
      return query(soql, options);
    };

    const { answerOf, editedAt } = await deletions.send(
      new Map([
        ['Account', [A1, A2]],
        ['Case', [K1, K2]],
      ]),
      new Map([A1, A2, K1, K2].map((id) => [id, Date.parse(at)])),
    );

    expect(sent()).toEqual([`Case ${K1},${K2}`, `Account ${A2}`]);
    expect([A1, A2, K1, K2].map((id) => answerOf(id).success)).toEqual([false, true, true, true]);
    expect(editedAt(A1)).toBeGreaterThan(Date.parse(at));
  });

  it('gives the target’s refusal of a record it keeps', async () => {
    const { org, deletions } = deleting();
    org.add('Case', { Id: K1, AccountId: A1 });

    const { answerOf } = await deletions.send(new Map([['Account', [A1, A2]]]));

    expect(answerOf(A2).success).toBe(true);
    expect(answerOf(A1)).toMatchObject({ success: false, errors: [expect.stringContaining(K1)] });
  });

  it('gives each record why nothing could be sent, and asks the target nothing for none', async () => {
    const { org, deletions } = deleting();
    const describeOrg = vi.spyOn(org, 'describe');

    expect((await deletions.send(new Map([['Account', []]]))).any).toBe(false);
    expect(describeOrg).not.toHaveBeenCalled();

    vi.spyOn(org, 'destroy').mockRejectedValue(new Error('socket hang up'));
    const { answerOf } = await deletions.send(new Map([['Account', [A1]]]));

    expect(answerOf(A1)).toEqual({ success: false, errors: ['socket hang up'] });
  });
});

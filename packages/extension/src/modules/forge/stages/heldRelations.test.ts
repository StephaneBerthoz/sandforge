import { describe, expect, it, vi } from 'vitest';
import { withoutHeldRelations, type RunAtTheGate } from './heldRelations.js';

const READ = '001000000000001AAA';
const OUTSIDE = '001000000000002AAA';
const NEAR = '003000000000001AAA';
const FAR = '003000000000002AAA';

/** A clone of one account: a contact of its own, one of an account outside, and a relation of each. */
const objects = (far: Record<string, unknown> = {}) => [
  { objectApiName: 'Account', rows: [{ Id: READ }] },
  {
    objectApiName: 'Contact',
    rows: [
      { Id: NEAR, AccountId: READ },
      { Id: FAR, AccountId: OUTSIDE, ...far },
    ],
  },
  {
    objectApiName: 'AccountContactRelation',
    rows: [
      { Id: 'r1', AccountId: READ, ContactId: NEAR },
      { Id: 'r2', AccountId: READ, ContactId: FAR },
    ],
    leftOut: { writtenBefore: 3 },
  },
];

function aRun(
  config: Partial<RunAtTheGate['config']> = {},
  over: Partial<RunAtTheGate> = {},
): RunAtTheGate {
  return {
    remapper: { get: () => undefined },
    idsRead: new Set([READ, NEAR, FAR]),
    config: {
      referenceFallback: 'nullify',
      expandOrphanParents: false,
      upsertMode: 'off',
      fieldMappings: {},
      ...config,
    },
    ...over,
  };
}

/** The target's Contact, its badge kept unique. */
const target = async () => ({
  ok: true as const,
  sets: { fields: [{ name: 'LastName' }, { name: 'Badge__c', unique: true }] },
});

/** How many relations are counted, and how many said held back. */
async function countedOf(...given: Parameters<typeof withoutHeldRelations>) {
  const relations = (await withoutHeldRelations(...given)).at(-1);
  return [relations?.rows.length, relations?.leftOut?.withoutAccount];
}

describe('the relations the gate leaves out for a contact without an account', () => {
  it('are those whose contact names an account the run neither read nor holds, said beside what was left out before', async () => {
    const shown = await withoutHeldRelations(objects(), aRun(), target);

    expect(shown.at(-1)).toEqual({
      objectApiName: 'AccountContactRelation',
      rows: [{ Id: 'r1', AccountId: READ, ContactId: NEAR }],
      leftOut: { writtenBefore: 3, withoutAccount: 1 },
    });
    expect(shown.slice(0, 2)).toEqual(objects().slice(0, 2));
  });

  it('are none where the contact has its account from the run, or none in the source', async () => {
    const written = { remapper: { get: (id: string) => (id === OUTSIDE ? '001T' : undefined) } };
    expect(await countedOf(objects(), aRun({}, written), target)).toEqual([2, undefined]);
    expect(await countedOf(objects({ AccountId: null }), aRun(), target)).toEqual([2, undefined]);
  });

  it('are none the write may send: a contact upserted, linked by a unique value, or copied with its account', async () => {
    const counted = [2, undefined];
    expect(await countedOf(objects(), aRun({ upsertMode: 'auto' }), target)).toEqual(counted);
    expect(await countedOf(objects(), aRun({ expandOrphanParents: true }), target)).toEqual(
      counted,
    );
    expect(await countedOf(objects({ Badge__c: 'B-1' }), aRun(), target)).toEqual(counted);
    for (const to of ['Badge__c', 'AccountId']) {
      const mapped = aRun({ fieldMappings: { Contact: { Legacy__c: to } } });
      expect(await countedOf(objects(), mapped, target), to).toEqual(counted);
    }
  });

  it('are none where the target will not say which of its fields are unique', async () => {
    const unread = async () => ({ ok: false as const, error: new Error('INVALID_SESSION_ID') });
    expect(await countedOf(objects(), aRun(), unread)).toEqual([2, undefined]);
  });

  it('of a run that carries ids as read, are left out only where it writes accounts', async () => {
    const keep = aRun({ referenceFallback: 'keep' });
    expect(await countedOf(objects(), keep, target)).toEqual([1, 1]);
    expect(await countedOf(objects().slice(1), keep, target)).toEqual([2, undefined]);
  });

  it('asks the target nothing of a run without a relation or a contact', async () => {
    const asked = vi.fn(target);
    const [account, contact] = objects();
    await withoutHeldRelations(
      [account, contact].flatMap((o) => (o ? [o] : [])),
      aRun(),
      asked,
    );
    expect(asked).not.toHaveBeenCalled();
  });
});

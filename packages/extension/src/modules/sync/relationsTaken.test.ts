import { describe, expect, it } from 'vitest';
import { fakeId } from '../../test/sampleSource.js';
import { MemoryRemovalOrg } from '../../test/memoryRemovalOrg.js';
import { untied, type RecordTies } from './deletionTies.js';
import { keepingRelations, relationsTaken, type RelationReads } from './relationsTaken.js';

const RELATION = 'AccountContactRelation';
const [A1, A2, A3] = [1, 2, 3].map((n) => fakeId('001', n));
const [C1, C2, C3] = [1, 2, 3].map((n) => fakeId('003', n));
const [R1, R2, R3, R4] = [1, 2, 3, 4].map((n) => fakeId('07k', n));
const key = (id: string): string => id.slice(0, 15);

/** A field of the relation's describe. */
const field = (name: string, createable: boolean, type = 'string') => ({
  name,
  queryable: true,
  createable,
  isReference: false,
  type,
});

/** Two contacts under the first account, one under the second, and their relations to others. */
function target(): MemoryRemovalOrg {
  const org = new MemoryRemovalOrg({});
  for (const Id of [A1, A2, A3]) org.add('Account', { Id });
  org.add('Contact', { Id: C1, AccountId: A1 });
  org.add('Contact', { Id: C2, AccountId: A1 });
  org.add('Contact', { Id: C3, AccountId: A2 });
  for (const [Id, ContactId, AccountId, IsDirect] of [
    [R1, C1, A3, false],
    [R2, C2, A1, true],
    [R3, C3, A1, false],
    [R4, C3, A3, false],
  ]) {
    const held = { Roles: 'Influencer', Score__c: 3 };
    org.add(RELATION, { Id: String(Id), ContactId, AccountId, IsDirect, ...held });
  }
  return org;
}

/** What the relations are read with, and the statements asked. */
function reading(org: MemoryRemovalOrg, over: Partial<RelationReads> = {}) {
  const asked: string[] = [];
  const reads: RelationReads = {
    describe: async (name) =>
      name === RELATION
        ? {
            fields: [
              field('Id', false),
              field('ContactId', true),
              field('AccountId', true),
              field('Roles', true),
              field('Score__c', false),
              field('Scan__c', true, 'base64'),
            ],
          }
        : { deletedWith: new Set([`${RELATION}.AccountId`]) },
    query: async (soql) => {
      asked.push(soql);
      return (await org.query(soql)).records;
    },
    ...over,
  };
  return { asked, reads };
}

const going = (...records: Array<readonly [string, string, ...string[]]>): RecordTies[] =>
  records.map(([name, id, ...parents]) => ({
    ...untied(name, id),
    goesWith: new Set(parents.map(key)),
  }));

describe('keepingRelations', () => {
  const records = [{ Id: R1, ContactId: C1, AccountId: A3, Roles: 'Influencer' }];

  it('keeps what they hold in the backup of the run first, then their ids in its file', async () => {
    const told: string[] = [];
    const { keepRelations } = keepingRelations(
      {
        id: 'sync-before-1',
        keep: async (name, kept) => {
          await Promise.resolve();
          told.push(`backup ${name} ${JSON.stringify(kept)}`);
        },
      },
      { relationsKept: (backup, ids) => void told.push(`file ${backup} ${ids.join()}`) },
    );

    await keepRelations?.(records);

    expect(told).toEqual([
      `backup ${RELATION} ${JSON.stringify(records)}`,
      `file sync-before-1 ${R1}`,
    ]);
  });

  it('names none in the file when the backup could not take them', async () => {
    const named: string[] = [];
    const { keepRelations } = keepingRelations(
      { id: 'sync-before-1', keep: () => Promise.reject(new Error('ENOSPC')) },
      { relationsKept: (_backup, ids) => void named.push(...ids) },
    );

    await expect(keepRelations?.(records)).rejects.toThrow('ENOSPC');
    expect(named).toEqual([]);
  });

  it('is nothing of a run that keeps no backup, or no file', () => {
    expect(keepingRelations(undefined, {})).toEqual({});
    expect(keepingRelations({ id: 'b', keep: async () => undefined }, undefined)).toEqual({});
  });
});

describe('relationsTaken', () => {
  it('reads the relations of the contacts that go, and at the accounts that go, with what a user may give them', async () => {
    const { asked, reads } = reading(target());

    const { relations, unread } = await relationsTaken(
      going(['Account', A1], ['Contact', C1, A1]),
      reads,
    );

    expect(unread).toBeUndefined();
    expect(relations.map(({ record }) => record)).toEqual([
      { Id: R1, ContactId: C1, AccountId: A3, Roles: 'Influencer' },
      { Id: R3, ContactId: C3, AccountId: A1, Roles: 'Influencer' },
    ]);
    // The first goes with its contact's own account, which the org refuses for it.
    expect(relations.map(({ ties }) => [ties.id, [...ties.goesWith], ties.mayRefuse])).toEqual([
      [R1, [C1, A3, A1].map(key), true],
      // The other's account stays: named all the same, a session may delete it after.
      [R3, [C3, A1, A2].map(key), false],
    ]);
    expect(relations.every(({ ties }) => ties.onlyWithAnother && ties.unnamed)).toBe(true);
    expect(asked).toHaveLength(4);
  });

  it('takes a contact alone as leaving its account, which keeps nothing from it', async () => {
    const { asked, reads } = reading(target());

    const { relations } = await relationsTaken(going(['Contact', C1]), reads);

    expect(relations.map(({ ties }) => [ties.id, [...ties.goesWith], ties.mayRefuse])).toEqual([
      [R1, [C1, A3].map(key), false],
    ]);
    // No account goes: whose contacts go with it is not asked.
    expect(asked).toHaveLength(1);
  });

  it('knows of a contact the run does not name the account it goes with, when that one is to go too', async () => {
    const { reads } = reading(target());

    // Nothing else goes under the second account: its contact is named by its relations alone.
    const { relations } = await relationsTaken(
      [untied('Account', A2), untied('Account', A3)],
      reads,
    );

    const [ofTheirs, ofAnother] = [R4, R1].map((id) =>
      relations.find(({ ties }) => ties.id === id),
    );
    expect(ofTheirs?.ties).toMatchObject({
      goesWith: new Set([C3, A3, A2].map(key)),
      mayRefuse: true,
    });
    // The account of the other stays for now: a session may delete it later.
    expect(ofAnother?.ties).toMatchObject({
      goesWith: new Set([C1, A3, A1].map(key)),
      mayRefuse: false,
    });
  });

  it('asks nothing of an org without them, nor for a run that deletes neither contact nor account', async () => {
    const org = target();
    const { asked, reads } = reading(org, { describe: async () => ({ deletedWith: new Set() }) });
    const { asked: others, reads: known } = reading(org);

    expect(await relationsTaken(going(['Account', A1]), reads)).toEqual({ relations: [] });
    expect(await relationsTaken(going(['Case', fakeId('500', 1)]), known)).toEqual({
      relations: [],
    });
    expect(await relationsTaken(going(['Account', A1]), {})).toEqual({ relations: [] });
    expect([...asked, ...others]).toEqual([]);
  });

  it('gives those it read, with why, when the org would not give the others', async () => {
    const org = target();
    const { reads } = reading(org, {
      query: async (soql) => {
        if (soql.includes('AND AccountId IN')) throw new Error('the org took too long');
        return (await org.query(soql)).records;
      },
    });

    const { relations, unread } = await relationsTaken(
      going(['Account', A1], ['Contact', C1, A1]),
      reads,
    );

    expect(relations.map(({ ties }) => ties.id)).toEqual([R1]);
    expect(unread).toBe('the org took too long');
  });

  it('reads no further once stopped', async () => {
    const { asked, reads } = reading(target(), { signal: AbortSignal.abort() });
    expect(await relationsTaken(going(['Account', A1], ['Contact', C1, A1]), reads)).toEqual({
      relations: [],
    });
    expect(asked).toEqual([]);
  });
});

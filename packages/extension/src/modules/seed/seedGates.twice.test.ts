import { describe, expect, it } from 'vitest';
import type { SeedObjectConfig, SeedRelation, SeedTemplate } from '@sandforge/shared';
import type { FitBudget } from '../forge/fitBudget.js';
import { describedFieldsOf, requiredForAccountKinds } from './describedFields.js';
import { fitSeedTemplate, fittedTemplate, seedCountsAt, seedLeavesEmptyOf } from './seedFit.js';
import { templateForAccountKinds } from './seedRecordTypes.js';
import { seedRunLinksOf } from './seedRunLinks.js';
import { declaredMembership } from './SeedRunVerifier.js';
import {
  seedRowBytes,
  seedRunReads,
  seedRunSlicesOf,
  seedStorageBytes,
  seedStorageGate,
  seedWritesEstimate,
} from './seedStorage.js';

/*
 * What a seed is held to before it writes, and checked by after, of a
 * template that gives an object more than once: each counts by object, and
 * counted the last entry alone.
 */

const KB = 1024;

function entry(
  objectApiName: string,
  recordCount: number,
  extra: Partial<SeedObjectConfig> = {},
): SeedObjectConfig {
  return {
    objectApiName,
    recordCount,
    fieldRules: [],
    excludedFields: [],
    insertOrder: 0,
    batchSize: 200,
    ...extra,
  };
}

const template = (objects: SeedObjectConfig[], relations: SeedRelation[] = []): SeedTemplate => ({
  id: 'twice',
  name: 'twice',
  description: '',
  version: 1,
  strategy: 'faker',
  objects,
  relations,
  tags: [],
  createdAt: '2026-12-29T00:00:00.000Z',
  updatedAt: '2026-12-29T00:00:00.000Z',
});

const contactsUnder = (count: number): SeedRelation => ({
  childObject: 'Contact',
  lookupField: 'AccountId',
  parentObject: 'Account',
  parents: { kind: 'generated' },
  distribution: { mode: 'perParent', count },
});

const refers = (fieldApiName: string, referenceObject: string) => ({
  fieldApiName,
  ruleType: 'reference' as const,
  config: { referenceObject },
});

const countsOf = (objects: readonly SeedObjectConfig[]) =>
  objects.map((o) => [o.objectApiName, o.recordCount]);

describe('the fit of a template that gives an object twice', () => {
  const budget = (bytes: number): FitBudget => ({
    bytes,
    terms: { remainingMB: 500, maxMB: 500, share: 0.8, roundingMB: 0.5, limitedBy: 'storage' },
  });
  const room = { perRecord: [], notCounted: [] };

  it('proposes the object once, and cuts both entries in the share they had', () => {
    const seeded = template([entry('Account', 60), entry('Account', 20), entry('Contact', 20)]);
    const { proposal, records } = fitSeedTemplate({
      template: seeded,
      personObjects: [],
      budget: budget(50 * 2 * KB),
      room,
    });

    expect(proposal.objects).toEqual([
      { objectApiName: 'Account', before: 80, after: 40 },
      { objectApiName: 'Contact', before: 20, after: 10 },
    ]);
    expect(records).toBe(50);
    expect(countsOf(fittedTemplate(seeded, proposal).objects)).toEqual([
      ['Account', 30],
      ['Account', 10],
      ['Contact', 10],
    ]);
  });

  it('leaves one record at least to each entry, and holds the object to its cap', () => {
    const seeded = template([entry('Account', 90), entry('Account', 10)]);
    expect(seedCountsAt(seeded, 0.001)).toEqual(new Map([['Account', 2]]));
    expect(seedCountsAt(seeded, 1, { objects: { Account: 20 } })).toEqual(
      new Map([['Account', 20]]),
    );
  });

  it('keeps the rows of one entry whole, and scales the other', () => {
    const rows = Array.from({ length: 5 }, (_, i) => ({ key: `r${i}`, values: { Name: `${i}` } }));
    const seeded = template([entry('Account', 5, { rows }), entry('Account', 40)]);
    const counts = seedCountsAt(seeded, 0.5);

    expect(counts).toEqual(new Map([['Account', 25]]));
    expect(
      countsOf(
        fittedTemplate(seeded, {
          objects: [{ objectApiName: 'Account', before: 45, after: 25 }],
        }).objects,
      ),
    ).toEqual([
      ['Account', 5],
      ['Account', 20],
    ]);
  });

  it('holds a child to what the parents of both entries can take', () => {
    const seeded = template(
      [entry('Account', 60), entry('Account', 40), entry('Contact', 150), entry('Contact', 50)],
      [contactsUnder(2)],
    );
    expect(seedCountsAt(seeded, 0.5)).toEqual(
      new Map([
        ['Account', 50],
        ['Contact', 100],
      ]),
    );
  });
});

describe('the storage and the requests of a template that gives an object twice', () => {
  const persons = { id: '012000000000001AAA', developerName: 'PersonAccount' };
  const typed = (staticValue: string) => ({
    fieldApiName: 'RecordTypeId',
    ruleType: 'static' as const,
    config: { staticValue },
  });
  const field = (fieldApiName: string) => ({
    fieldApiName,
    ruleType: 'static' as const,
    config: { staticValue: 'x' },
  });

  it('weighs what a flow creates under the records of both entries', async () => {
    const gate = await seedStorageGate(
      {
        request: async () => ({
          DataStorageMB: { Max: 5, Remaining: 5 },
          DailyApiRequests: { Max: 15_000, Remaining: 15_000 },
        }),
      },
      template([entry('Account', 500), entry('Account', 500)]),
      [],
      'my-dev-org',
      undefined,
      {},
      {},
      {
        perRecord: [
          {
            objectApiName: 'Account',
            act: 'insert',
            bytes: 2 * KB,
            creates: [{ objectApiName: 'Task', by: 'Open a task' }],
          },
        ],
      },
    );

    // Two thousand records at 2 KB: a thousand accounts, a task under each.
    expect(gate.check.estimateMB).toBeCloseTo((2000 * 2) / 1024, 2);
  });

  it('writes accounts of both kinds, each entry without the other kind’s fields and at its own weight', async () => {
    const kinds = templateForAccountKinds(
      template([
        entry('Account', 10, { fieldRules: [typed(persons.id), field('LastName'), field('Name')] }),
        entry('Account', 30, { fieldRules: [field('Name'), field('PersonEmail')] }),
      ]),
      [persons],
    );
    if ('refusal' in kinds) throw new Error(kinds.refusal);

    expect(kinds.personObjects).toEqual(['Account']);
    expect(kinds.template.objects.map((o) => o.fieldRules.map((r) => r.fieldApiName))).toEqual([
      ['RecordTypeId', 'LastName'],
      ['Name'],
    ]);
    expect(kinds.template.objects.map((o) => o.accountKind)).toEqual([undefined, 'business']);

    const bytes = (10 * 4 + 30 * 2) * KB;
    expect(seedStorageBytes(kinds.template, kinds.personObjects)).toBe(bytes);
    expect(seedRowBytes(kinds.template, kinds.personObjects)).toEqual({ Account: bytes / 40 });

    const describe = describedFieldsOf(async () => ({
      fields: [
        { name: 'Name', type: 'string', createable: true, nillable: false },
        { name: 'LastName', type: 'string', createable: true, nillable: false },
      ],
    }));
    const required = requiredForAccountKinds(describe, kinds.personObjects);
    const names = async (at: number) =>
      (await required('Account', kinds.template.objects[at])).map((f) => f.fieldApiName);
    expect(await names(0)).toEqual(['LastName']);
    expect(await names(1)).toEqual(['Name']);
  });

  it('describes the object once, and links the roles of every opportunity entry', () => {
    const once = template([entry('Account', 10)]);
    const twice = template([entry('Account', 5), entry('Account', 5)]);
    expect(seedRunReads(twice)).toBe(seedRunReads(once));

    const roles = (...opportunities: number[]) =>
      seedWritesEstimate(
        template([
          ...opportunities.map((n) => entry('Opportunity', n)),
          entry('OpportunityContactRole', 600),
        ]),
        { bulkThreshold: 10_000 },
      );
    // The same three calls of opportunities, and the roles of all of them read and updated.
    expect(roles(400, 200)).toBe(roles(600));
  });

  it('prices the inserts by the narrower slice of the two entries', async () => {
    const wide = Array.from({ length: 100 }, (_, i) => field(`F${i}__c`));
    const slices = await seedRunSlicesOf(
      template([
        entry('Account', 20_000, { fieldRules: wide }),
        entry('Account', 20_000, { fieldRules: [field('Name')] }),
      ]),
      {},
    );
    expect(slices).toEqual(new Map([['Account', 5_000]]));
  });
});

describe('what the entries of an object leave in a field', () => {
  it('is empty on every record only when each entry leaves it so', async () => {
    const read = {
      objects: [{ objectApiName: 'Contact', flows: [{ requiresFilled: ['AccountId'] }] }],
    } as never;
    const unset = async () => ({ empty: new Set(['AccountId']), filled: new Set<string>() });
    const leaves = async (...entries: SeedObjectConfig[]) =>
      (await seedLeavesEmptyOf({ objects: entries }, read, unset))('Contact', 'AccountId');
    const empty = entry('Contact', 5);
    const filled = entry('Contact', 5, { fieldRules: [refers('AccountId', 'Account')] });

    expect(await leaves(empty, empty)).toBe('every');
    expect(await leaves(filled, empty)).toBe('some');
    expect(await leaves(filled, filled)).toBe('none');
  });
});

describe('the lookups a run declares of an object given twice', () => {
  const account = '001000000000001AAA';
  const opportunity = '006000000000001AAA';
  const created = [
    { objectApiName: 'Account', ids: [account] },
    { objectApiName: 'Opportunity', ids: [opportunity] },
  ];

  it('holds one entry’s to its object, and the other’s to its own', () => {
    const links = seedRunLinksOf(
      template([
        entry('Account', 1),
        entry('Opportunity', 1),
        entry('Task', 1, { fieldRules: [refers('WhatId', 'Account')] }),
        entry('Task', 1, { fieldRules: [refers('WhatId', 'Opportunity')] }),
      ]),
    );

    expect(links).toEqual([
      {
        objectApiName: 'Task',
        field: 'WhatId',
        parentObject: 'Account',
        parents: 'run',
        orObjects: ['Opportunity'],
      },
    ]);
    expect(declaredMembership({ created, links })).toEqual([
      expect.objectContaining({ among: [account, opportunity] }),
    ]);
  });

  it('holds an empty lookup the other entry fills, and one it gives a value of its own', () => {
    const lookupOf = (other: Partial<SeedObjectConfig>) =>
      declaredMembership({
        created,
        links: seedRunLinksOf(
          template([
            entry('Account', 1),
            entry('Contact', 1, { fieldRules: [refers('AccountId', 'Account')] }),
            entry('Contact', 1, other),
          ]),
        ),
      })[0];

    expect(lookupOf({})).toMatchObject({ parents: 'run', emptyHolds: true });
    const given = lookupOf({ rows: [{ key: 'c', values: { AccountId: account } }] });
    expect(given).toMatchObject({ parents: 'org', heldBefore: true });
    expect(given.emptyHolds).toBeUndefined();
  });
});

import { describe, expect, it, vi } from 'vitest';

import { readDraftObjects, type DraftReads } from './rulesDraftRead.js';

const classifiedEmail = {
  name: 'Email',
  classification: { complianceGroups: ['GDPR'], classification: 'PII' as const },
};

describe('readDraftObjects', () => {
  it("reads every object's describe and their classification in one read", async () => {
    const reads: DraftReads = {
      describe: vi.fn(async (objectApiName: string) => [
        { name: 'Email', type: 'email', label: `${objectApiName} email` },
      ]),
      classify: vi.fn(async (objects: readonly string[]) => ({
        objects: new Map(
          objects.map((o) => [
            o,
            { fields: new Map(o === 'Contact' ? [['email', classifiedEmail]] : []) },
          ]),
        ),
        requests: 1,
      })),
    };

    const read = await readDraftObjects(reads, ['Contact', 'Lead', 'Contact']);

    expect(reads.classify).toHaveBeenCalledTimes(1);
    expect(reads.classify).toHaveBeenCalledWith(['Contact', 'Lead']);
    expect(read.toolingRequests).toBe(1);
    expect(read.objects.map((o) => o.objectApiName)).toEqual(['Contact', 'Lead']);
    expect(read.objects[0].classified.has('email')).toBe(true);
    expect(read.objects[0].refused).toBeUndefined();
    expect(read.objects[1].classified.size).toBe(0);
  });

  it("keeps the org's answer for an object it would not classify or describe, and reads the others", async () => {
    const reads: DraftReads = {
      describe: async (objectApiName) => {
        if (objectApiName === 'Secret__c')
          throw new Error('INVALID_TYPE: sObject type not supported');
        return [{ name: 'Name', type: 'string' }];
      },
      classify: async () => ({
        objects: new Map([
          ['Contact', { fields: new Map(), refused: 'INSUFFICIENT_ACCESS' }],
          ['Secret__c', { fields: new Map() }],
          ['Lead', { fields: new Map() }],
        ]),
        requests: 1,
      }),
    };

    const read = await readDraftObjects(reads, ['Contact', 'Secret__c', 'Lead']);

    expect(read.objects).toEqual([
      expect.objectContaining({ objectApiName: 'Contact', refused: 'INSUFFICIENT_ACCESS' }),
      expect.objectContaining({
        objectApiName: 'Secret__c',
        fields: [],
        refused: 'INVALID_TYPE: sObject type not supported',
      }),
      expect.objectContaining({
        objectApiName: 'Lead',
        fields: [{ name: 'Name', type: 'string' }],
      }),
    ]);
    expect(read.objects[2].refused).toBeUndefined();
  });

  it('drafts every object from the detector alone when the classification read throws', async () => {
    const read = await readDraftObjects(
      {
        describe: async () => [{ name: 'Name', type: 'string' }],
        classify: async () => {
          throw new Error('The org connection cannot read the Tooling API.');
        },
      },
      ['Contact'],
    );

    expect(read.objects[0].refused).toBe('The org connection cannot read the Tooling API.');
    expect(read.toolingRequests).toBe(0);
  });
});

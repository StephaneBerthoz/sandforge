import { afterEach, describe, expect, it, vi } from 'vitest';
import { emptyStaysLine, undoLeavesLine } from './emptyStays.js';
import { RELAYED_BY_VARIABLE } from './scriptRunner.js';

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('what the dry run of an emptying says last', () => {
  it('counts what would stay of each object, with what keeps it and the code the emptying ends on', () => {
    const stays = [
      {
        objectApiName: 'Account',
        records: { records: 1200 },
        why: 'keptBy',
        by: ['Case.AccountId'],
      },
      { objectApiName: 'Order', records: { records: 2, atMost: true }, why: 'activated' },
      { objectApiName: 'AccountContactRelation', records: { records: 3 }, why: 'direct' },
      { objectApiName: 'Contact', why: 'keptBy', by: ['Lead__c.Contact__c', 'Case.ContactId'] },
    ] as const;

    expect(
      emptyStaysLine(
        'partial',
        stays.map((each) => ({ ...each, by: undefined })),
      ),
    ).toContain('Account: 1,200 would stay, kept by what blocks them');
    expect(
      emptyStaysLine(
        'partial',
        stays.map((each) => ('by' in each ? { ...each, by: [...each.by] } : each)),
      ),
    ).toBe(
      'The emptying would end partial, exit 3: Account: 1,200 would stay, kept by Case.AccountId; ' +
        'Order: at most 2 would stay, left activated, which keeps them and what they hang from; ' +
        'AccountContactRelation: 3 would stay, deleted only with their contact; Contact: some ' +
        'would stay, kept by Lead__c.Contact__c, Case.ContactId.',
    );
    expect(emptyStaysLine('success', [])).toBeUndefined();
  });

  it('names five kinds and counts the others', () => {
    const many = Array.from({ length: 7 }, (_, i) => ({
      objectApiName: `Item${i}__c`,
      records: { records: 1 },
      why: 'keptBy' as const,
    }));

    const line = emptyStaysLine('partial', many) ?? '';

    expect(line).toContain('Item4__c');
    expect(line).not.toContain('Item5__c');
    expect(line).toContain('and 2 more kind(s), said above.');
  });

  it('names no code to the reader of a command that relays it, which has its own', () => {
    vi.stubEnv(RELAYED_BY_VARIABLE, 'sandforge mcp');

    expect(emptyStaysLine('failure', [{ objectApiName: 'Account', why: 'keptBy' }])).toBe(
      'The emptying would end in failure: Account: some would stay, kept by what blocks them.',
    );
  });
});

describe('what the dry run of an undo says last', () => {
  it('counts what stays deleted, as the dry run of the emptying said it', () => {
    expect(
      undoLeavesLine('partial', [
        {
          objectApiName: 'PricebookEntry',
          field: 'Product2Id',
          parent: 'Product2',
          reason: 'restricted',
          records: { records: 1 },
        },
        { objectApiName: 'Attachment', reason: 'notRestorable', records: { records: 4 } },
      ]),
    ).toBe(
      'The undo would end partial, exit 3: what the emptying said Undo cannot bring back stays ' +
        'deleted (PricebookEntry: 1, by Product2Id; Attachment: 4).',
    );
  });
});

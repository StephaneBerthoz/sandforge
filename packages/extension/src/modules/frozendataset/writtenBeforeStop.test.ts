import { describe, expect, it } from 'vitest';
import type { LoadWritten } from './FrozenDatasetLoader.js';
import { writtenPerObjectPart } from './writtenBeforeStop.js';

const written = (over: Partial<Record<keyof LoadWritten, unknown>>): LoadWritten =>
  ({
    perObject: [],
    placeholders: [],
    purge: { deleted: {}, deactivated: {}, failures: [] },
    ...over,
  }) as unknown as LoadWritten;

const none = { inserted: 0, placeholders: 0, failed: 0, deleted: 0, deactivated: 0 };

describe('writtenPerObjectPart', () => {
  it('says nothing of a load that had written nothing', () => {
    expect(writtenPerObjectPart(written({}))).toEqual({});
    expect(
      writtenPerObjectPart(
        written({ perObject: [{ objectApiName: 'Account', inserted: 0, failed: [] }] }),
      ),
    ).toEqual({});
  });

  it('counts per object what a load inserted, had refused, made, purged and never sent, with the lookups and the statuses left to set, those it came before last', () => {
    expect(
      writtenPerObjectPart(
        written({
          perObject: [
            { objectApiName: 'Account', inserted: 20, failed: [] },
            { objectApiName: 'Contact', inserted: 6, failed: [{}], notInserted: 3 },
          ],
          left: {
            records: [
              { objectApiName: 'Contact', records: 3 },
              { objectApiName: 'Case', records: 5 },
            ],
            lookups: [
              { objectApiName: 'Account', field: 'Main__c', records: 2 },
              { objectApiName: 'Account', field: 'Backup__c', records: 1 },
            ],
            statuses: [{ objectApiName: 'Order', records: 4 }],
          },
          placeholders: [{ placeholderObjectApiName: 'Account' }],
          purge: { deleted: { Lead: 2 }, deactivated: { Product2: 1 }, failures: [] },
        }),
      ),
    ).toEqual({
      writtenPerObject: [
        {
          objectApiName: 'Account',
          ...none,
          inserted: 20,
          placeholders: 1,
          lookupsLeft: [
            { field: 'Main__c', records: 2 },
            { field: 'Backup__c', records: 1 },
          ],
        },
        { objectApiName: 'Contact', ...none, inserted: 6, failed: 1, notSent: 3 },
        { objectApiName: 'Lead', ...none, deleted: 2 },
        { objectApiName: 'Product2', ...none, deactivated: 1 },
        { objectApiName: 'Case', ...none, notSent: 5 },
        { objectApiName: 'Order', ...none, statusesLeft: 4 },
      ],
    });
  });
});

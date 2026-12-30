import { describe, expect, it } from 'vitest';
import type { SyncObjectConfig } from '@sandforge/shared';
import { syncClassificationRefusal } from './syncClassificationRefusal.js';

const object = (
  objectApiName: string,
  operation: SyncObjectConfig['operation'] = 'insert',
): SyncObjectConfig => ({
  objectApiName,
  operation,
  fieldMappings: [],
  transformRules: [],
  excludedFields: [],
  addOnFields: [],
  batchSize: 200,
  insertOrder: 0,
});

/** A source that gave no classification of these objects. */
const refusedOf = (...names: string[]) => ({
  classificationRefused: () =>
    names.map((objectApiName) => ({ objectApiName, message: 'INSUFFICIENT_ACCESS' })),
});

describe('syncClassificationRefusal', () => {
  it('names each object the run writes and nobody accepted, with the three places to accept it', () => {
    const objects = [object('Contact'), object('Lead'), object('Case', 'delete')];

    expect(syncClassificationRefusal({ objects }, refusedOf())).toBeUndefined();
    const refusal = syncClassificationRefusal(
      { objects, acceptUnreadClassification: ['Asset'] },
      refusedOf('Contact', 'Lead', 'Case'),
    );
    expect(refusal).toContain('the fields of Contact, Lead (INSUFFICIENT_ACCESS).');
    expect(refusal).toContain(
      'the box of the review on the Sync page, --accept-unread-classification Contact,Lead on ' +
        'the command line, or Contact, Lead under acceptUnreadClassification in the configuration. ' +
        'Nothing was written.',
    );
    expect(refusal).not.toContain('Case');
  });

  it('lets through the objects accepted by name, and refuses for the others alone', () => {
    const objects = [object('Contact'), object('Lead')];
    const accepted = (...acceptUnreadClassification: string[]) =>
      syncClassificationRefusal(
        { objects, acceptUnreadClassification },
        refusedOf('Contact', 'Lead'),
      );

    expect(accepted('Contact', 'Lead')).toBeUndefined();
    expect(accepted('Contact')).toContain('the fields of Lead (INSUFFICIENT_ACCESS).');
  });
});

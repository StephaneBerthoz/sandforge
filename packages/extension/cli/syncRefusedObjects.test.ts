import { describe, it, expect } from 'vitest';
import type { SyncObjectResult } from '@sandforge/shared';
import { refusedObjectLines } from './syncRefusedObjects.js';

const result = (objectApiName: string, errors: string[]): SyncObjectResult =>
  ({ objectApiName, processed: 3, success: 3 - errors.length, errors }) as SyncObjectResult;

describe('refusedObjectLines', () => {
  it('says the counts and the refusals of the objects that have some, and nothing of the others', () => {
    expect(
      refusedObjectLines([result('Account', []), result('Contact', ['A: a', 'B: b'])], {
        counts: ({ objectApiName, processed }) => `${objectApiName}: ${processed} processed`,
        errors: (errors) => errors.map((error) => `${error}!`),
      }),
    ).toEqual(['  Contact: 3 processed', '      A: a!', '      B: b!']);
  });
});

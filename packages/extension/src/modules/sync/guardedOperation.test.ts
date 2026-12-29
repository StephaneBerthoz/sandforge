import { describe, expect, it } from 'vitest';
import type { SyncOperation } from '@sandforge/shared';

import { guardedOperationOf } from './guardedOperation.js';

const writing = (...operations: SyncOperation[]) => ({
  mode: 'full' as const,
  objects: operations.map((operation) => ({ operation })),
});

describe('guardedOperationOf', () => {
  it('is the heaviest of the objects’ operations, whatever their order', () => {
    expect(guardedOperationOf(writing())).toBe('insert');
    expect(guardedOperationOf(writing('insert', 'upsert', 'update'))).toBe('upsert');
    expect(guardedOperationOf(writing('delete', 'insert'))).toBe('delete');
  });

  it('is a delete for a delta run that carries deletions, and for no other', () => {
    const upserts = writing('upsert');
    expect(guardedOperationOf({ ...upserts, mode: 'delta', propagateDeletes: true })).toBe(
      'delete',
    );
    expect(guardedOperationOf({ ...upserts, mode: 'delta', propagateDeletes: false })).toBe(
      'upsert',
    );
    expect(guardedOperationOf({ ...upserts, mode: 'full', propagateDeletes: true })).toBe('upsert');
  });
});

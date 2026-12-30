import { describe, expect, it } from 'vitest';
import { nodeTheRunAdds } from './nodeTheRunAdds.js';

describe('nodeTheRunAdds', () => {
  it('goes in the run, unmeasured, with no personal field told of it', () => {
    const fields = [{ createable: true }, { createable: false }, {}];
    expect(nodeTheRunAdds('Product2', fields, 3)).toMatchObject({
      objectApiName: 'Product2',
      included: true,
      level: 3,
      recordCount: 0,
      fieldCount: 3,
      createableFieldCount: 1,
      piiFields: [],
      anonymizeFields: [],
    });
  });
});

import { describe, expect, it } from 'vitest';
import { forgeNodeError, readForgeNodeError } from './forge-node-errors.js';

describe('what discovery says of an object it could not read', () => {
  it('keeps the org’s words after its own', () => {
    expect(forgeNodeError('countUnavailable', 'MALFORMED_QUERY: Implementation restriction')).toBe(
      'Record count unavailable: MALFORMED_QUERY: Implementation restriction',
    );
    expect(forgeNodeError('describeUnavailable')).toBe('Describe unavailable: unknown error');
  });

  it.each(['countUnavailable', 'describeUnavailable'] as const)('reads back %s', (what) => {
    expect(readForgeNodeError(forgeNodeError(what, 'NOT_FOUND: gone'))).toEqual({
      what,
      why: 'NOT_FOUND: gone',
    });
    expect(readForgeNodeError(forgeNodeError(what))).toEqual({ what });
  });

  it('knows no other text', () => {
    expect(readForgeNodeError('INVALID_FIELD: No such column')).toBeUndefined();
  });
});

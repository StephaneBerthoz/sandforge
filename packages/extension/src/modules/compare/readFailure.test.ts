import { describe, expect, it } from 'vitest';
import { readFailureSaid } from './readFailure.js';

describe('why a type was not read, in a line', () => {
  it.each([
    [{ cause: 'network', said: 'socket hang up' }, 'the org could not be reached (socket hang up)'],
    [{ cause: 'proxy', said: 'HTTP 403' }, 'the proxy of this machine refused the call (HTTP 403)'],
    [{ cause: 'session' }, 'the session with the org has expired'],
    [{ cause: 'notReturned' }, 'listed, but not returned'],
    [
      { cause: 'refused', said: 'INSUFFICIENT_ACCESS: no access' },
      'INSUFFICIENT_ACCESS: no access',
    ],
  ] as const)('says %o', (why, said) => {
    expect(readFailureSaid({ componentType: 'PermissionSet', side: 'target', ...why })).toBe(
      `PermissionSet in the target: ${said}`,
    );
  });
});

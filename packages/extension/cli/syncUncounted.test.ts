import { describe, expect, it } from 'vitest';
import type { SyncExecutionResult } from '@sandforge/shared';
import {
  SyncRunFailure,
  SyncRunRefused,
  SyncRunUncounted,
} from '../src/modules/sync/SyncRunFailure.js';
import { asCountRefusal, countRefusal } from './syncUncounted.js';

const RESULT = { objectResults: [] } as unknown as SyncExecutionResult;

describe('a sync whose records could not be counted, as the command line refuses it', () => {
  it('has a code of its own when the org answered the count with an error', () => {
    expect(countRefusal('INVALID_FIELD: no such column')).toEqual({
      code: 'SYNC_COUNT_UNREAD',
      message:
        'The records to write could not be counted (INVALID_FIELD: no such column), so nothing was written.',
    });
  });

  it.each([
    ['ORG_TEMPORARILY_UNREACHABLE', 'getaddrinfo ENOTFOUND example.invalid', 'getaddrinfo'],
    ['PROXY_REFUSED', 'PROXY_REFUSED: the proxy answered 407', 'the proxy answered 407'],
  ])('keeps the code of a call that reached no org: %s', (code, unread, said) => {
    const refusal = countRefusal(unread);

    // A job that tries again on that code goes on doing so.
    expect(refusal.code).toBe(code);
    expect(refusal.message).toContain(`could not be counted (${said}`);
  });

  it('refuses the run that stopped on it, and leaves any other error as it is', () => {
    const uncounted = new SyncRunUncounted('words', RESULT, 'INVALID_FIELD: no such column');

    const refused = asCountRefusal(uncounted);

    expect(refused).toBeInstanceOf(SyncRunRefused);
    expect(refused).toMatchObject({ ...countRefusal(uncounted.unread), result: RESULT });
    for (const other of [
      new SyncRunFailure('stopped part way', RESULT),
      new SyncRunRefused('no room', RESULT, 'SYNC_STORAGE_EXCEEDED'),
      new Error('lost'),
      'lost',
    ]) {
      expect(asCountRefusal(other)).toBe(other);
    }
  });
});

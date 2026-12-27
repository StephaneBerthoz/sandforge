import { describe, expect, it } from 'vitest';
import { scratchOrgsLeftOut } from './scratchOrgsLeftOut.js';

/** An entry of `sf org list auth --json`. */
const held = (username: string, over: Record<string, unknown> = {}): Record<string, unknown> => ({
  alias: '',
  username,
  orgId: '00D000000000001AAA',
  isScratchOrg: true,
  isExpired: false,
  ...over,
});
const heldAs = (orgs: unknown): string => JSON.stringify({ status: 0, result: orgs });
const listedAs = (result: Record<string, unknown[]>): string =>
  JSON.stringify({ status: 0, result });

describe('scratchOrgsLeftOut', () => {
  it('counts each scratch org sf holds a session of and leaves out of its list, once', () => {
    const count = scratchOrgsLeftOut(
      heldAs([held('one@example.com'), held('two@example.com'), held('two@example.com')]),
      listedAs({ nonScratchOrgs: [{ username: 'dev@example.com' }], scratchOrgs: [] }),
    );

    expect(count).toBe(2);
  });

  it('counts none the list holds, nor one past its date, nor an org that is no scratch org', () => {
    const count = scratchOrgsLeftOut(
      heldAs([
        held('listed@example.com'),
        held('past@example.com', { isExpired: true }),
        held('dev@example.com', { isScratchOrg: false, isExpired: 'unknown' }),
      ]),
      listedAs({ scratchOrgs: [{ username: 'listed@example.com' }] }),
    );

    expect(count).toBe(0);
  });

  it('counts none where sf says it holds no org at all, or its answer does not read', () => {
    const none = JSON.stringify({ status: 1, name: 'noOrgsFound' });
    expect(scratchOrgsLeftOut(heldAs([held('one@example.com')]), none)).toBe(1);
    for (const answer of ['', '@salesforce/cli/2.162.7', heldAs({ nonScratchOrgs: [] })]) {
      expect(scratchOrgsLeftOut(answer, none), answer).toBe(0);
    }
  });
});

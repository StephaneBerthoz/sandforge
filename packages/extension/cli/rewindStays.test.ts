import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RewindStays } from '../src/modules/checkpoint/rewindForetold.js';
import { rewindStaysLine } from './rewindStays.js';
import { RELAYED_BY_VARIABLE } from './scriptRunner.js';

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('what the dry run of a rewind says last', () => {
  const stays: RewindStays[] = [
    { objectApiName: 'Lead', count: 1200, why: 'convertedLead' },
    { objectApiName: 'Case', why: 'unread' },
  ];

  it('counts what would still differ, object by object, with why and the code the rewind ends on', () => {
    expect(rewindStaysLine('partial', stays)).toBe(
      'The rewind would end partial, exit 3, as the org would still differ: Lead 1,200 converted ' +
        'since; Case could not be read.',
    );
    expect(rewindStaysLine('failure', stays)).toContain('would end in failure, exit 1, as');
    expect(rewindStaysLine('success', [])).toBeUndefined();
  });

  it('names five kinds, counts the others, and no code to the reader of a command that relays it', () => {
    vi.stubEnv(RELAYED_BY_VARIABLE, 'sandforge mcp');
    const many = Array.from({ length: 7 }, (_, i) => ({
      objectApiName: `Item${i}__c`,
      count: 1,
      why: 'holdsLeft' as const,
    }));

    const line = rewindStaysLine('partial', many) ?? '';

    expect(line).toContain(
      'The rewind would end partial, as the org would still differ: Item0__c 1',
    );
    expect(line).not.toContain('Item5__c');
    expect(line).toMatch(/; and 2 more, said above\.$/);
  });
});

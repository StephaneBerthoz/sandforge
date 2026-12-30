import { describe, expect, it } from 'vitest';

import { removalRefusalOf, sweepsAlone } from './loadRemovalRefusal.js';
import type { RecordedLoad } from './SasReferenceIdMappingStore.js';

const ENDED = '2026-10-01T10:02:00.000Z';
const ACCOUNT = '001000000000001AAA';
const CALL = { objectApiName: 'Contact', rows: 3, at: ENDED };
const removal = { removedAt: ENDED, deleted: 1, alreadyGone: 0, kept: 0, refused: 0 };

const load = (overrides: Partial<RecordedLoad> = {}): RecordedLoad => ({
  orgId: 'org-dev',
  mapping: new Map([['Account-1', ACCOUNT]]),
  created: [{ objectApiName: 'Account', referenceIds: ['Account-1'] }],
  startedAt: '2026-10-01T10:00:00.000Z',
  endedAt: ENDED,
  removalStamps: {},
  removalSpans: [],
  ...overrides,
});
const alone = (overrides: Partial<RecordedLoad> = {}): RecordedLoad =>
  load({ mapping: new Map(), created: [], inFlight: CALL, callsAlone: true, ...overrides });

const asked = { targetOrgId: 'org-dev', loadedAt: ENDED };

describe('removalRefusalOf', () => {
  it('refuses nothing of a load with records left to take', () => {
    expect(removalRefusalOf(load(), asked)).toBeUndefined();
  });

  it('says why nothing is taken: no load, another, one that does not say what it created, one taken back', () => {
    expect(removalRefusalOf(undefined, asked)?.code).toBe('NO_LOAD');
    expect(removalRefusalOf(load({ endedAt: CALL.at + '1' }), asked)?.code).toBe('LOAD_CHANGED');
    expect(removalRefusalOf(load({ created: undefined }), asked)?.code).toBe('NOT_RECORDED');
    expect(removalRefusalOf(load({ removal }), asked)?.code).toBe('ALREADY_REMOVED');
    expect(removalRefusalOf(load({ created: [] }), asked)).toEqual({
      code: 'NOTHING_TO_REMOVE',
      message: 'This load created no record to delete.',
    });
  });

  it('sends a load killed as its first call went to its sweep, which finds what the call wrote', () => {
    const refused = removalRefusalOf(alone({ clock: [{ at: ENDED, ahead: 0 }] }), asked);
    expect(refused?.code).toBe('NOTHING_TO_REMOVE');
    expect(refused?.message).toContain('stopped during a call of 3 Contact row(s)');
    expect(refused?.message).toContain('Ask its removal with its sweep');
  });

  it('sends it to the person’s word when nothing dates its call: its sweep is refused', () => {
    const refused = removalRefusalOf(alone(), asked);
    expect(refused?.message).toContain('settle it at your word');
    expect(refused?.message).not.toContain('Ask its removal with its sweep');
  });
});

describe('sweepsAlone', () => {
  it('runs the sweep of a load taken back, and of one a call alone is left of', () => {
    expect(sweepsAlone('ALREADY_REMOVED', load({ removal }))).toBe(true);
    expect(sweepsAlone('NOTHING_TO_REMOVE', alone())).toBe(true);
  });

  it('runs none of a load that created nothing and holds no call, nor of one refused for anything else', () => {
    expect(sweepsAlone('NOTHING_TO_REMOVE', load({ created: [] }))).toBe(false);
    expect(sweepsAlone('LOAD_CHANGED', alone())).toBe(false);
    expect(sweepsAlone(undefined, load())).toBe(false);
  });
});

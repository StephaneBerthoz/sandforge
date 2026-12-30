import { beforeEach, describe, expect, it } from 'vitest';

import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { WithdrawnMaskings, withdrawnSentence } from './withdrawnMaskings.js';

const AT = new Date('2026-12-02T09:30:00.000Z');
let config: ConfigStore;
let withdrawn: WithdrawnMaskings;

beforeEach(() => {
  config = new ConfigStore(new InMemoryConfigStoreBackend());
  config.initialize();
  withdrawn = new WithdrawnMaskings(config);
});

describe('WithdrawnMaskings', () => {
  it('says of a masking that went when and why, of its org alone, the last time it went', () => {
    withdrawn.note('org-1', 'run-1', 'givenUp', new Date('2026-12-01T00:00:00.000Z'));
    withdrawn.note('org-1', 'run-1', 'snapshotGone', AT);
    expect(withdrawn.of('org-1', 'run-1')).toEqual({
      id: 'run-1',
      at: AT.toISOString(),
      why: 'snapshotGone',
    });
    expect(withdrawn.of('org-2', 'run-1')).toBeUndefined();
    expect(withdrawn.of('org-1', 'run-2')).toBeUndefined();
  });

  it('keeps the last hundred of an org', () => {
    for (let n = 1; n <= 101; n++) withdrawn.note('org-1', `run-${n}`, 'givenUp', AT);
    expect(withdrawn.of('org-1', 'run-1')).toBeUndefined();
    expect(withdrawn.of('org-1', 'run-2')).toBeDefined();
    expect(withdrawn.of('org-1', 'run-101')).toBeDefined();
  });

  it('passes over a note that does not read, and costs nothing where the store refuses', () => {
    config.set('anonymization:withdrawn:org-1', [{ id: 'run-1' }, 7], 'anonymizationCheckpoints');
    expect(withdrawn.of('org-1', 'run-1')).toBeUndefined();
    withdrawn.note('org-1', 'run-2', 'covered', AT);
    expect(withdrawn.of('org-1', 'run-2')).toBeDefined();
    config.set('anonymization:withdrawn:org-1', 'damaged', 'anonymizationCheckpoints');
    expect(withdrawn.of('org-1', 'run-2')).toBeUndefined();

    const refusing = new WithdrawnMaskings({
      get: () => {
        throw new Error('the store is closed');
      },
      set: () => {
        throw new Error('the store is closed');
      },
    });
    expect(() => refusing.note('org-1', 'run-1', 'givenUp')).not.toThrow();
    expect(refusing.of('org-1', 'run-1')).toBeUndefined();
  });
});

describe('withdrawnSentence', () => {
  it.each([
    ['snapshotGone', 'was withdrawn on 2026-12-02T09:30:00.000Z: no resume could carry it on'],
    ['covered', 'was given up on 2026-12-02T09:30:00.000Z by a run that masked every record'],
    ['givenUp', 'was given up on 2026-12-02T09:30:00.000Z. There is nothing to give up.'],
  ] as const)('of %s', (why, said) => {
    const sentence = withdrawnSentence({ id: 'run-1', at: AT.toISOString(), why });
    expect(sentence).toContain(`Masking run run-1 ${said}`);
    expect(sentence).toMatch(/There is nothing to give up\.$/);
  });
});

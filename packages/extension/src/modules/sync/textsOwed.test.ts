import { describe, expect, it, vi } from 'vitest';
import type { SyncDeltaOutcome } from '@sandforge/shared';
import { settleTextsOwed, textsOwedAfter, textsOwedOf, textsOwedSaid } from './textsOwed.js';
import type { SyncWatermark } from './SyncDelta.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const MARCH = '2026-03-01T00:00:00.000Z';
const JUNE = '2026-06-01T00:00:00.000Z';

describe('textsOwedAfter', () => {
  it('keeps what a delta read passed over, its date the first, and adds what the run left out', () => {
    const before = { since: MARCH, names: ['Contact'] };
    expect(textsOwedAfter(before, [], JUNE)).toEqual(before);
    expect(textsOwedAfter(before, ['Lead', 'Contact'], JUNE)).toEqual({
      since: MARCH,
      names: ['Contact', 'Lead'],
    });
  });

  it('starts at the run that left some out, and is none when an object read whole left none', () => {
    expect(textsOwedAfter(undefined, ['Contact'], JUNE)).toEqual({
      since: JUNE,
      names: ['Contact'],
    });
    expect(textsOwedAfter(undefined, [], JUNE)).toBeUndefined();
  });
});

describe('textsOwedOf', () => {
  const entry = (overrides: Partial<SyncWatermark>): SyncWatermark => ({
    sourceOrgId: 'src',
    targetOrgId: 'tgt',
    objectApiName: 'Case',
    watermark: JUNE,
    fingerprint: 'a'.repeat(64),
    recordedAt: JUNE,
    ...overrides,
  });

  it('puts together the objects of the configuration between its own orgs', () => {
    const entries = [
      entry({ textsOwed: { since: JUNE, names: ['Contact'] } }),
      entry({ objectApiName: 'Account', textsOwed: { since: MARCH, names: ['Lead'] } }),
      entry({ objectApiName: 'Contact' }),
      entry({ targetOrgId: 'other', textsOwed: { since: MARCH, names: ['User'] } }),
    ];
    expect(
      textsOwedOf(
        { kind: 'stored', state: { version: 1, entries } },
        { sourceOrgId: 'src', targetOrgId: 'tgt' },
      ),
    ).toEqual({ since: MARCH, names: ['Contact', 'Lead'], objects: ['Case', 'Account'] });
  });

  it('is none where nothing is stored', () => {
    expect(
      textsOwedOf({ kind: 'none' }, { sourceOrgId: 'src', targetOrgId: 'tgt' }),
    ).toBeUndefined();
  });
});

describe('textsOwedSaid', () => {
  const delta = (textsOwed?: SyncDeltaOutcome['textsOwed']): SyncDeltaOutcome => ({
    read: 'delta',
    changed: 0,
    deletionsChecked: false,
    deleted: 0,
    deleteFailed: 0,
    ...(textsOwed ? { textsOwed } : {}),
  });

  it('names the objects, the names missing and since when, and what writes the texts', () => {
    expect(
      textsOwedSaid([
        { objectApiName: 'Case', delta: delta({ since: MARCH, names: ['Contact'] }) },
        { objectApiName: 'Contact', delta: delta() },
        { objectApiName: 'Account' },
      ]),
    ).toBe(
      'texts of Case that may say a name of Contact are not written since 2026-03-01T00:00:00.000Z, ' +
        'as these names could not be read, and a delta run reads only what changed: give the user ' +
        'read access to Contact, to their fields and to their records, then have the texts written ' +
        'by a full run: "Run full next time" beside the configuration, or its mode set to full',
    );
  });

  it('says nothing of a run that read past none', () => {
    expect(textsOwedSaid([{ objectApiName: 'Case', delta: delta() }])).toBeUndefined();
  });
});

describe('settleTextsOwed', () => {
  const config = { id: 'config-1', sourceOrgId: 'src', targetOrgId: 'tgt' };

  it('hands the store the object, and leaves the run whole when it cannot be noted', () => {
    const settleTexts = vi.fn();
    settleTextsOwed({ settleTexts }, config, 'Case');
    expect(settleTexts).toHaveBeenCalledWith('config-1', config, 'Case');

    settleTexts.mockImplementation(() => {
      throw new Error('disk full');
    });
    expect(() => settleTextsOwed({ settleTexts }, config, 'Case')).not.toThrow();
    expect(() => settleTextsOwed(undefined, config, 'Case')).not.toThrow();
  });
});

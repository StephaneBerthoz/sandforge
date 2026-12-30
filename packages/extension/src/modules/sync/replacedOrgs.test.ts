import { describe, expect, it } from 'vitest';
import { fakeId } from '../../test/sampleSource.js';
import type { SyncDeltaState, SyncWatermark } from './SyncDelta.js';
import { withReplacedOrgs } from './replacedOrgs.js';

const [SOURCE, TARGET, NEW] = [fakeId('00D', 1), fakeId('00D', 2), fakeId('00D', 3)];
const AT = '2026-10-14T09:00:00.000Z';
const between = { sourceOrgId: 'src', targetOrgId: 'uat' };

const mark = (more: Partial<SyncWatermark> = {}): SyncWatermark => ({
  ...between,
  objectApiName: 'Account',
  watermark: '2026-10-13T09:00:00.000Z',
  fingerprint: 'a'.repeat(64),
  recordedAt: '2026-10-13T09:00:00.000Z',
  sourceOrganizationId: SOURCE,
  targetOrganizationId: TARGET,
  ...more,
});
const stateOf = (...entries: SyncWatermark[]): SyncDeltaState => ({ version: 1, entries });

describe('withReplacedOrgs', () => {
  it('leaves the watermarks as they are while the same orgs answer, in either length of their ids', () => {
    const state = stateOf(mark({ targetOrganizationId: TARGET.slice(0, 15) }));

    expect(withReplacedOrgs(state, between, { source: SOURCE, target: TARGET }, AT)).toEqual({
      state,
      targetReplaced: false,
    });
  });

  it('marks those of a target another org answers for, once', () => {
    const now = { source: SOURCE, target: NEW };

    const first = withReplacedOrgs(stateOf(mark()), between, now, AT);
    const again = withReplacedOrgs(first.state, between, now, '2026-10-15T09:00:00.000Z');

    expect(first.targetReplaced).toBe(true);
    expect(first.state.entries).toEqual([
      { ...mark(), refreshedAt: AT, targetOrganizationId: NEW },
    ]);
    expect(again).toEqual({ state: first.state, targetReplaced: false });
  });

  it('marks those of a source replaced apart, whose target holds what was written', () => {
    const { state, targetReplaced } = withReplacedOrgs(
      stateOf(mark()),
      between,
      { source: NEW, target: TARGET },
      AT,
    );

    expect(targetReplaced).toBe(false);
    expect(state.entries).toEqual([
      { ...mark(), sourceRefreshedAt: AT, sourceOrganizationId: NEW },
    ]);
  });

  it('leaves one of another org its alias named before, where the object has one of the orgs that answer', () => {
    const now = { source: SOURCE, target: NEW };
    const state = stateOf(
      mark(),
      mark({ targetOrgId: 'ci-uat', targetOrganizationId: NEW }),
      mark({ objectApiName: 'Contact' }),
    );

    const met = withReplacedOrgs(state, between, now, AT);

    expect(met.state.entries.map(({ refreshedAt }) => refreshedAt)).toEqual([
      undefined,
      undefined,
      AT,
    ]);
    expect(met.targetReplaced).toBe(true);
  });

  it.each([
    ['a watermark recorded without ids', stateOf(mark({ targetOrganizationId: undefined }))],
    ['one between other orgs', stateOf(mark({ targetOrgId: 'other' }))],
  ])('says nothing of %s', (_what, state) => {
    expect(withReplacedOrgs(state, between, { target: NEW }, AT).state).toBe(state);
  });

  it('says nothing of an org that did not say its id', () => {
    const state = stateOf(mark());
    expect(withReplacedOrgs(state, between, {}, AT).state).toBe(state);
  });
});

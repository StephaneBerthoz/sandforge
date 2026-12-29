import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CheckpointRefusal, RewindDiff } from '@sandforge/shared';

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import {
  COLLEAGUE,
  ORG_ID,
  SINCE,
  T0,
  account,
  clock,
  previewed,
  removeTaken,
  resultOf,
  rewound,
  stateOf,
  taken,
  type Taken,
} from '../../test/rewindTestOrg.js';
import { markDataChange } from './dataChangeMarks.js';
import { MASKED_SHOWN_FILE } from './maskedShown.js';
import { previewDirOf } from './OrgCheckpointStore.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * A rewind once the org moved under the preview it acts on: it sets aside of
 * the fields masked since what that preview did, no more and no less. This
 * machine's clock goes with the org's, a masking being dated on the one and a
 * record on the other.
 */

const MASKING = SINCE + 10 * 60_000;
const NAME = 'Account.Name';

const at = (ms: number): void => {
  clock.now = ms;
  vi.setSystemTime(ms);
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  at(T0);
});

afterEach(() => {
  vi.useRealTimers();
  removeTaken();
  vi.mocked(getJsforceConnection).mockReset();
});

const nameOf = (t: Taken, n: number): unknown =>
  t.org.all('Account').find((row) => row.Id === account(n))?.Name;

/** The first account given a name, and a minute gone by. */
function named(t: Taken, Name: string): void {
  t.org.edit('Account', account(1), { Name });
  at(clock.now + 60_000);
}

/** A masking of names by `run`, that wrote `Name` in the first account. */
async function masked(t: Taken, run: string, Name: string): Promise<void> {
  const said = (kind: 'masking' | 'masked') =>
    markDataChange(
      ORG_ID,
      { kind, fields: [NAME], run },
      { root: t.store.root, now: new Date(clock.now) },
    );
  await said('masking');
  named(t, Name);
  await said('masked');
}

/** The third account renamed by a colleague, then the first one's name masked. */
async function maskedOnce(): Promise<Taken> {
  const t = await taken();
  at(SINCE);
  t.org.edit('Account', account(3), { Name: 'Renamed' }, COLLEAGUE);
  at(MASKING);
  await masked(t, 'run-1', 'Masked');
  at(clock.now + 10 * 60_000);
  return t;
}

/** The masked name put back by hand, and the preview: one account to give back, nothing to ask. */
async function shown(): Promise<{ t: Taken; diff: RewindDiff }> {
  const t = await maskedOnce();
  named(t, 'Account one');
  const diff = await previewed(t);
  expect(diff.maskedSince).toBeUndefined();
  expect(diff.objects.find((o) => o.objectApiName === 'Account')?.toGiveBack.records).toBe(1);
  return { t, diff };
}

/** The refusal of a rewind, the org as it was. */
async function refusalOf(
  t: Taken,
  previewId: string,
  request: Parameters<typeof rewound>[2] = {},
): Promise<CheckpointRefusal> {
  const before = stateOf(t.org);
  const outcome = await rewound(t, previewId, request);
  if (outcome.rewound) throw new Error(`rewound: ${JSON.stringify(outcome.result)}`);
  expect(stateOf(t.org)).toEqual(before);
  return outcome.refusal;
}

describe('a rewind whose preview had nothing masked to ask about', () => {
  it('gives back what the preview said, and names the record changed in a masked field since as left', async () => {
    const { t, diff } = await shown();
    named(t, 'After the preview');

    const result = resultOf(await rewound(t, diff.previewId));

    expect(result.status).toBe('partial');
    expect(result.restored).toMatchObject([{ objectApiName: 'Account', restored: 1 }]);
    expect(result.residual).toMatchObject([
      { objectApiName: 'Account', reason: 'changedSincePreview', ids: [account(1)] },
    ]);
    expect([nameOf(t, 1), nameOf(t, 3)]).toEqual(['After the preview', 'Account three']);
  });

  it('does the same acting on that preview as read', async () => {
    const { t, diff } = await shown();
    named(t, 'After the preview');

    const result = resultOf(await rewound(t, diff.previewId, { request: { reusesPreview: diff } }));

    expect(result.status).toBe('partial');
    expect(result.residual).toMatchObject([
      { objectApiName: 'Account', reason: 'changedSincePreview', ids: [account(1)] },
    ]);
    expect([nameOf(t, 1), nameOf(t, 3)]).toEqual(['After the preview', 'Account three']);
  });

  it('is refused, nothing written, once a masking ended after the preview, and goes through when its values are back', async () => {
    const { t, diff } = await shown();
    await masked(t, 'run-2', 'Masked again');

    const refusal = await refusalOf(t, diff.previewId);

    expect(refusal.code).toBe('REWIND_PREDATES_ERASURE');
    expect(refusal.message).toMatch(
      /^DataOps masked Account\.Name in DEV-ED on .* UTC, after the preview was read: .* preview it again, .* No record was written\.$/,
    );
    // Said apart for the page, which words it in its own language.
    expect(refusal.reasons).toEqual([
      { code: 'maskedAfterPreview', names: [NAME], at: expect.any(String) },
    ]);
    // The way out it names: a preview that sets the names aside, and says so.
    const again = await previewed(t);
    expect(again.maskedSince?.fields).toEqual([NAME]);
    expect(resultOf(await rewound(t, again.previewId)).restored).toEqual([]);
    expect([nameOf(t, 1), nameOf(t, 3)]).toEqual(['Masked again', 'Renamed']);

    named(t, 'Account one');
    const whole = await previewed(t);
    expect(resultOf(await rewound(t, whole.previewId)).status).toBe('success');
    expect(stateOf(t.org).live).toEqual(t.atCheckpoint.live);
  });

  it('goes through on the same preview once what a masking since wrote is back', async () => {
    const { t, diff } = await shown();
    await masked(t, 'run-2', 'Masked again');
    named(t, 'Account one');

    expect(resultOf(await rewound(t, diff.previewId)).status).toBe('success');
    expect(stateOf(t.org).live).toEqual(t.atCheckpoint.live);
  });
});

describe('a rewind whose preview set masked fields aside', () => {
  it('leaves them, as said, once their values are back in the org', async () => {
    const t = await maskedOnce();
    const diff = await previewed(t);
    expect(diff.maskedSince?.fields).toEqual([NAME]);
    named(t, 'Account one');

    expect(resultOf(await rewound(t, diff.previewId)).status).toBe('success');
    expect(nameOf(t, 3)).toBe('Renamed');
  });

  it('sets aside all that was masked, as said, acting on a preview an earlier version read', async () => {
    const { t, diff } = await shown();
    rmSync(join(previewDirOf(t.folder, diff.previewId), MASKED_SHOWN_FILE));

    expect(resultOf(await rewound(t, diff.previewId)).restored).toEqual([]);
    expect(nameOf(t, 3)).toBe('Renamed');
  });

  it('stops before it writes when what the preview kept does not read', async () => {
    const { t, diff } = await shown();
    const file = join(previewDirOf(t.folder, diff.previewId), MASKED_SHOWN_FILE);
    writeFileSync(file, readFileSync(file, 'utf8').slice(0, 10));
    const before = stateOf(t.org);

    await expect(rewound(t, diff.previewId)).rejects.toThrow();
    expect(stateOf(t.org)).toEqual(before);
  });
});

describe('a rewind whose preview gave masked fields back', () => {
  it('is refused, not asked to, once another masking ended: it would leave what that preview gave back', async () => {
    const t = await maskedOnce();
    const diff = await previewed(t, { acceptUnmask: true });
    expect(diff.maskedSince?.givenBack).toBe(true);
    await masked(t, 'run-2', 'Masked again');
    named(t, 'Account one');

    expect((await refusalOf(t, diff.previewId)).code).toBe('REWIND_PREDATES_ERASURE');
  });
});

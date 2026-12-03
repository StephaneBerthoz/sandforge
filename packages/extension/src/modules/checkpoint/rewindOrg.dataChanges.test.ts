import { existsSync, readdirSync } from 'node:fs';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import {
  COLLEAGUE,
  LONG_AGO,
  ORG_ID,
  PREVIEWED,
  SINCE,
  T0,
  account,
  clock,
  contact,
  removeTaken,
  request,
  resultOf,
  rewound,
  stateOf,
  taken,
  type Taken,
} from '../../test/rewindTestOrg.js';
import { markDataChange } from './dataChangeMarks.js';
import { previewCheckpoint } from './previewCheckpoint.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * A rewind to a checkpoint taken before a masking or an erasure of DataOps,
 * on the memory org: the fields masked since are set aside unless the rewind
 * is asked to give them back, and an erasure since refuses it unless it is
 * asked to rewind all the same (`dataChangeMarks.ts`).
 */

beforeEach(() => {
  clock.now = T0;
});

afterEach(() => {
  removeTaken();
  vi.mocked(getJsforceConnection).mockReset();
});

/** A colleague, then a masking, changed what the checkpoint holds: names and a contact's name. */
function maskedSince(t: Taken): void {
  clock.now = SINCE;
  t.org.edit('Account', account(1), { Name: 'Masked one' }, COLLEAGUE);
  t.org.edit('Contact', contact(1), { LastName: 'Masked' }, COLLEAGUE);
  t.org.edit('Account', account(3), { Industry: 'Retail' }, COLLEAGUE);
}

/** What a masking run of DataOps keeps as it ends, `at` on this machine's clock. */
async function masking(t: Taken, fields: string[], at: number): Promise<void> {
  await markDataChange(
    ORG_ID,
    { kind: 'masked', fields },
    { root: t.store.root, now: new Date(at) },
  );
}

/** The preview a user reads, asked as the page or the command line asks it. */
async function preview(
  t: Taken,
  asked: { acceptUnmask?: boolean; acceptErased?: boolean } = {},
): ReturnType<typeof previewCheckpoint> {
  clock.now = Math.max(clock.now, PREVIEWED);
  return previewCheckpoint({ org: t.org, store: t.store }, { ...request(t), ...asked });
}

describe('previewCheckpoint after a masking since the checkpoint', () => {
  it('sets the fields masked since aside and names them, while what else changed is still given back', async () => {
    const t = await taken();
    maskedSince(t);
    await masking(t, ['Account.Name', 'Contact.LastName', 'Lead.Email'], SINCE + 1_000);

    const outcome = await preview(t);

    if (!outcome.previewed) throw new Error(outcome.refusal.message);
    expect(outcome.diff.maskedSince).toEqual({
      fields: ['Account.Name', 'Contact.LastName'],
      at: new Date(SINCE + 1_000).toISOString(),
    });
    const giveBack = Object.fromEntries(
      outcome.diff.objects
        .filter((object) => object.toGiveBack.records > 0)
        .map((object) => [object.objectApiName, object.toGiveBack.records]),
    );
    // The industry changed by hand is given back; the masked names are not.
    expect(giveBack).toEqual({ Account: 1 });
    expect(outcome.refusal).toBeUndefined();
  });

  it('compares them too, and says it gives them back, when asked to unmask', async () => {
    const t = await taken();
    maskedSince(t);
    await masking(t, ['Account.Name', 'Contact.LastName'], SINCE + 1_000);

    const outcome = await preview(t, { acceptUnmask: true });

    if (!outcome.previewed) throw new Error(outcome.refusal.message);
    expect(outcome.diff.maskedSince).toMatchObject({ givenBack: true });
    const giveBack = Object.fromEntries(
      outcome.diff.objects.map((object) => [object.objectApiName, object.toGiveBack.records]),
    );
    expect(giveBack).toEqual({ Account: 2, Contact: 1 });
  });

  it('says nothing of a masking that ended before the take began: the checkpoint holds its values', async () => {
    const t = await taken();
    maskedSince(t);
    await masking(t, ['Account.Name'], LONG_AGO);

    const outcome = await preview(t);

    if (!outcome.previewed) throw new Error(outcome.refusal.message);
    expect(outcome.diff.maskedSince).toBeUndefined();
  });
});

describe('rewindOrg after a masking since the checkpoint', () => {
  it('leaves the masked values as they are, gives back the rest, and keeps the checkpoint’s own fields as they were', async () => {
    const t = await taken();
    maskedSince(t);
    await masking(t, ['Account.Name', 'Contact.LastName'], SINCE + 1_000);
    const outcome = await preview(t);
    if (!outcome.previewed) throw new Error(outcome.refusal.message);

    const result = resultOf(await rewound(t, outcome.diff.previewId));

    const live = stateOf(t.org).live as Record<string, Array<Record<string, unknown>>>;
    expect(live['Account']?.find((row) => row.Id === account(1))?.Name).toBe('Masked one');
    expect(live['Contact']?.find((row) => row.Id === contact(1))?.LastName).toBe('Masked');
    expect(live['Account']?.find((row) => row.Id === account(3))?.Industry).toBe('Energy');
    expect(result.status).toBe('success');
    const read = await t.store.read(t.checkpoint.checkpointId);
    expect(read?.checkpoint?.ignoredFields).toEqual([]);
  });

  it('gives the values from before the masking back when asked to unmask', async () => {
    const t = await taken();
    maskedSince(t);
    await masking(t, ['Account.Name', 'Contact.LastName'], SINCE + 1_000);
    const outcome = await preview(t, { acceptUnmask: true });
    if (!outcome.previewed) throw new Error(outcome.refusal.message);

    resultOf(await rewound(t, outcome.diff.previewId, { request: { acceptUnmask: true } }));

    expect(stateOf(t.org).live).toEqual(t.atCheckpoint.live);
  });
});

describe('a rewind to a checkpoint taken before an erasure', () => {
  async function erased(t: Taken): Promise<void> {
    clock.now = SINCE;
    t.org.trash('Contact', contact(2), COLLEAGUE);
    await markDataChange(
      ORG_ID,
      { kind: 'erased', objects: ['Contact'] },
      { root: t.store.root, now: new Date(SINCE + 1_000) },
    );
  }

  it('is said refused by its preview, which names the erasure', async () => {
    const t = await taken();
    await erased(t);

    const outcome = await preview(t);

    if (!outcome.previewed) throw new Error(outcome.refusal.message);
    expect(outcome.diff.erasedSince).toEqual({
      objects: ['Contact'],
      at: new Date(SINCE + 1_000).toISOString(),
    });
    expect(outcome.refusal).toMatchObject({
      code: 'REWIND_PREDATES_ERASURE',
      message: expect.stringContaining('DataOps erased a person') as unknown,
    });
    const accepted = await preview(t, { acceptErased: true });
    expect(accepted.previewed && accepted.refusal).toBeFalsy();
  });

  it('is refused before it writes anything, and brings the person back only when accepted', async () => {
    const t = await taken();
    await erased(t);
    const outcome = await preview(t, { acceptErased: true });
    if (!outcome.previewed) throw new Error(outcome.refusal.message);
    const before = stateOf(t.org);

    const refused = await rewound(t, outcome.diff.previewId);

    expect(refused).toMatchObject({
      rewound: false,
      refusal: { code: 'REWIND_PREDATES_ERASURE' },
    });
    expect(t.org.updates).toEqual([]);
    expect(stateOf(t.org)).toEqual(before);
    expect(existsSync(t.folder.rewindsDir) ? readdirSync(t.folder.rewindsDir) : []).toEqual([]);

    resultOf(await rewound(t, outcome.diff.previewId, { request: { acceptErased: true } }));
    expect(t.org.inBin('Contact').map((row) => row.Id)).not.toContain(contact(2));
  });
});

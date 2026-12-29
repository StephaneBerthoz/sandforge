import { existsSync, readdirSync } from 'node:fs';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import {
  COLLEAGUE,
  FIELDS,
  LONG_AGO,
  ORG_ID,
  PERSON_FLAG,
  PREVIEWED,
  PersonAccountTestOrg,
  RewindTestOrg,
  SINCE,
  STAMP_FIELDS,
  T0,
  account,
  baseRecords,
  clock,
  contact,
  previewed,
  removeTaken,
  request,
  resultOf,
  rewound,
  stateOf,
  taken,
  takenBeside,
  writable,
  type Taken,
} from '../../test/rewindTestOrg.js';
import { changedSince, dataChangesOf, markDataChange } from './dataChangeMarks.js';
import { previewCheckpoint } from './previewCheckpoint.js';
import { DELETED_BEFORE_MASKING_WORDS } from './rewindOrg.js';
import { undoCheckpoint } from './undoCheckpoint.js';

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
  asked: { acceptUnmask?: boolean; maskedShownAt?: string; acceptErased?: boolean } = {},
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
    const at = new Date(SINCE + 1_000).toISOString();
    expect(outcome.diff.maskedSince).toEqual({
      fields: ['Account.Name', 'Contact.LastName'],
      at,
      maskedAt: { 'Account.Name': at, 'Contact.LastName': at },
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

  it('sets them all aside again when a masking ended after the list the yes was said to, and compares them on a yes to the new one', async () => {
    const t = await taken();
    maskedSince(t);
    await masking(t, ['Account.Name'], SINCE + 1_000);
    const seen = async (asked: Parameters<typeof preview>[1]) => {
      const outcome = await preview(t, asked);
      if (!outcome.previewed) throw new Error(outcome.refusal.message);
      const { maskedSince, objects } = outcome.diff;
      const given = objects.reduce((sum, object) => sum + object.toGiveBack.records, 0);
      return { at: maskedSince?.at ?? '', fields: maskedSince?.fields, given, said: maskedSince };
    };
    const first = await seen({});
    await masking(t, ['Contact.LastName'], SINCE + 2_000);

    const second = await seen({ acceptUnmask: true, maskedShownAt: first.at });

    expect(second.said).not.toHaveProperty('givenBack');
    expect(second.fields).toEqual(['Account.Name', 'Contact.LastName']);
    // The industry changed by hand alone.
    expect(second.given).toBe(1);
    const third = await seen({ acceptUnmask: true, maskedShownAt: second.at });
    expect(third.said).toMatchObject({ givenBack: true });
    expect(third.given).toBe(3);
  });

  it('compares them on a yes to the list of a masking killed on its way, which each read of it dates later', async () => {
    const t = await taken();
    maskedSince(t);
    await markDataChange(
      ORG_ID,
      { kind: 'masking', fields: ['Account.Name'], run: 'run-1' },
      { root: t.store.root, now: new Date(SINCE + 1_000) },
    );
    const first = await preview(t);
    if (!first.previewed) throw new Error(first.refusal.message);
    const shown = first.diff.maskedSince?.at ?? '';
    // The list is dated by this machine's clock, as it is read.
    await vi.waitUntil(() => Date.now() > Date.parse(shown));

    const outcome = await preview(t, { acceptUnmask: true, maskedShownAt: shown });

    if (!outcome.previewed) throw new Error(outcome.refusal.message);
    expect(Date.parse(outcome.diff.maskedSince?.at ?? '')).toBeGreaterThan(Date.parse(shown));
    expect(outcome.diff.maskedSince).toMatchObject({ givenBack: true });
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

  it('ends clean on a person account whose first and last name were masked, its name being the org’s to make', async () => {
    const fields = {
      ...FIELDS,
      Account: [
        ...STAMP_FIELDS,
        writable('Name'),
        writable('FirstName'),
        writable('LastName'),
        PERSON_FLAG,
      ],
      Contact: [
        ...STAMP_FIELDS,
        writable('LastName'),
        writable('AccountId', 'reference', { referenceTo: ['Account'] }),
        PERSON_FLAG,
      ],
    };
    const t = await taken((org) => {
      baseRecords(org);
      org.addPersonAccount(
        { Id: account(9), Name: 'Ada Real', FirstName: 'Ada', LastName: 'Real' },
        contact(9),
      );
    }, new RewindTestOrg({ fields }));
    clock.now = SINCE;
    t.org.edit(
      'Account',
      account(9),
      { FirstName: 'Mask', LastName: 'Ed', Name: 'Mask Ed' },
      COLLEAGUE,
    );
    await masking(t, ['Account.FirstName', 'Account.LastName'], SINCE + 1_000);

    const diff = await previewed(t);
    expect(diff.objects.find((o) => o.objectApiName === 'Account')?.toGiveBack.records).toBe(0);
    const result = resultOf(await rewound(t, diff.previewId));

    expect(result.status).toBe('success');
    expect(t.org.updates).toEqual([]);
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

/*
 * A rewind accepts the list its preview showed: what DataOps masked or erased
 * after it, the person confirming never read.
 */
describe('rewindOrg, asked with what the list accepted said', () => {
  const LISTED = SINCE + 1_000;
  const LATER = PREVIEWED + 60_000;

  /** An account masked, and the preview read with its values given back: what was then listed. */
  async function accepted(): Promise<{ t: Taken; previewId: string; shown: string }> {
    const t = await taken();
    clock.now = SINCE;
    t.org.edit('Account', account(1), { Name: 'Masked one' }, COLLEAGUE);
    await masking(t, ['Account.Name'], LISTED);
    const diff = await previewed(t, { acceptUnmask: true });
    return { t, previewId: diff.previewId, shown: diff.maskedSince?.at ?? '' };
  }

  it('is refused, nothing written, once a masking ended after that list, and goes through on the new one', async () => {
    const { t, previewId, shown } = await accepted();
    t.org.edit('Contact', contact(1), { LastName: 'Masked' }, COLLEAGUE);
    await masking(t, ['Contact.LastName', 'Lead.Email'], LATER);
    clock.now = LATER + 60_000;
    const before = stateOf(t.org);

    const outcome = await rewound(t, previewId, {
      request: { acceptUnmask: true, maskedShownAt: shown },
    });

    if (outcome.rewound) throw new Error('rewound');
    expect(outcome.refusal).toEqual({
      code: 'REWIND_PREDATES_ERASURE',
      message:
        'DataOps masked Contact.LastName in DEV-ED on 2026-10-22 14:08 UTC, after the list you ' +
        'accepted was read: this rewind would give back the values from before that masking too. ' +
        'Rewind refused; preview it again, then accept what the new list says. No record was ' +
        'written.',
      reasons: [
        {
          code: 'maskedSince',
          names: ['Contact.LastName'],
          at: new Date(LATER).toISOString(),
          afterList: true,
        },
      ],
    });
    expect(stateOf(t.org)).toEqual(before);

    const next = await previewed(t, { acceptUnmask: true });
    expect(next.maskedSince?.fields).toEqual(['Account.Name', 'Contact.LastName']);
    resultOf(
      await rewound(t, next.previewId, {
        request: { acceptUnmask: true, maskedShownAt: next.maskedSince?.at ?? '' },
      }),
    );
    expect(stateOf(t.org).live).toEqual(t.atCheckpoint.live);
  });

  it('goes through when nothing was masked after it, or nothing the checkpoint holds', async () => {
    const { t, previewId, shown } = await accepted();
    await masking(t, ['Lead.Email'], LATER);

    resultOf(
      await rewound(t, previewId, { request: { acceptUnmask: true, maskedShownAt: shown } }),
    );

    expect(stateOf(t.org).live).toEqual(t.atCheckpoint.live);
  });

  it('goes through after a masking killed on its way, which each read of the list dates anew', async () => {
    const t = await taken();
    clock.now = SINCE;
    t.org.edit('Account', account(1), { Name: 'Masked one' }, COLLEAGUE);
    await markDataChange(
      ORG_ID,
      { kind: 'masking', fields: ['Account.Name'], run: 'run-1' },
      { root: t.store.root, now: new Date(LISTED) },
    );
    const diff = await previewed(t, { acceptUnmask: true });

    resultOf(
      await rewound(t, diff.previewId, {
        request: { acceptUnmask: true, maskedShownAt: diff.maskedSince?.at ?? '' },
      }),
    );

    expect(stateOf(t.org).live).toEqual(t.atCheckpoint.live);
  });

  it('is refused for an erasure ended after the one accepted, and goes through on that one alone', async () => {
    const t = await taken();
    maskedSince(t);
    const erasing = (at: number): Promise<void> =>
      markDataChange(
        ORG_ID,
        { kind: 'erased', objects: ['Contact'] },
        { root: t.store.root, now: new Date(at) },
      );
    await erasing(LISTED);
    const { previewId, erasedSince } = await previewed(t);
    const asked = { request: { acceptErased: true, erasedShownAt: erasedSince?.at ?? '' } };
    await erasing(LATER);
    const before = stateOf(t.org);

    const outcome = await rewound(t, previewId, asked);

    if (outcome.rewound) throw new Error('rewound');
    expect(outcome.refusal.code).toBe('REWIND_PREDATES_ERASURE');
    expect(outcome.refusal.message).toContain('DataOps erased a person');
    expect(outcome.refusal.message).toContain('after the list you accepted was read');
    expect(outcome.refusal.reasons).toMatchObject([{ code: 'erasedSince', afterList: true }]);
    expect(stateOf(t.org)).toEqual(before);
    const next = await previewed(t);
    resultOf(
      await rewound(t, next.previewId, {
        request: { acceptErased: true, erasedShownAt: next.erasedSince?.at ?? '' },
      }),
    );
  });
});

describe('a rewind to a checkpoint taken before a masking of a person account, one record under two objects', () => {
  const REAL = {
    FirstName: 'Ada',
    LastName: 'Real',
    Phone: '+33 1 00 00 00 09',
    PersonEmail: 'ada.real@corp-sample.test',
    PersonMailingStreet: '9 Real street',
    Nickname__pc: 'Ady',
  };
  /** An org that holds the records of the others, and a person account. */
  const personAccounts = (): Promise<Taken> =>
    taken((org) => {
      baseRecords(org);
      org.edit('Contact', contact(1), { Email: 'one@corp-sample.test' });
      org.addPersonAccount(
        { Id: account(9), Name: 'Ada Real', Industry: 'Energy', ...REAL },
        contact(9),
      );
    }, new PersonAccountTestOrg());
  const personOf = (t: Taken) => t.org.all('Account').find((row) => row.Id === account(9));

  it.each([
    ['Email', 'PersonEmail', 'masked@example.invalid'],
    ['MailingStreet', 'PersonMailingStreet', 'Masked street'],
    ['FirstName', 'FirstName', 'Masked'],
    ['LastName', 'LastName', 'Masked'],
    ['Phone', 'Phone', '+33 0 00 00 00 00'],
    ['Nickname__c', 'Nickname__pc', 'Masked'],
  ])(
    'leaves what its contact’s %s was masked as, naming it on the account too',
    async (field, held, value) => {
      const t = await personAccounts();
      clock.now = SINCE;
      t.org.edit('Contact', contact(9), { [field]: value }, COLLEAGUE);
      await masking(t, [`Contact.${field}`], SINCE + 1_000);

      const outcome = await preview(t);

      if (!outcome.previewed) throw new Error(outcome.refusal.message);
      const result = resultOf(await rewound(t, outcome.diff.previewId));
      expect(personOf(t)?.[held]).toBe(value);
      expect(result.status).toBe('success');
      expect(outcome.diff.maskedSince?.fields).toContain(`Account.${held}`);
      expect(t.org.updates).toEqual([]);
    },
  );

  it('gives it back when asked to unmask, and what else changed on that person whatever is asked', async () => {
    const t = await personAccounts();
    clock.now = SINCE;
    t.org.edit('Contact', contact(9), { Email: 'masked@example.invalid' }, COLLEAGUE);
    t.org.edit('Account', account(9), { Industry: 'Retail' }, COLLEAGUE);
    await masking(t, ['Contact.Email'], SINCE + 1_000);

    resultOf(await rewound(t, (await previewed(t)).previewId));

    expect(personOf(t)).toMatchObject({
      PersonEmail: 'masked@example.invalid',
      Industry: 'Energy',
    });

    clock.now += 60_000;
    const { previewId } = await previewed(t, { acceptUnmask: true });
    resultOf(await rewound(t, previewId, { request: { acceptUnmask: true } }));
    expect(personOf(t)).toMatchObject({ PersonEmail: REAL.PersonEmail });
  });

  it('is not undone unasked once it deleted one, masked as a contact while the recycle bin held it', async () => {
    const t = await taken(baseRecords, new PersonAccountTestOrg());
    clock.now = SINCE;
    t.org.addPersonAccount({ Id: account(9), Name: 'Ada Real', ...REAL }, contact(9));
    const { rewindId } = resultOf(await rewound(t, (await previewed(t)).previewId));
    expect(personOf(t)).toBeUndefined();
    await masking(t, ['Contact.Email'], clock.now + 1_000);
    clock.now += 60_000;
    const read = await t.store.read(t.checkpoint.checkpointId);
    const undo = (acceptUnmask: boolean) =>
      undoCheckpoint(
        { org: t.org, undelete: (ids) => t.org.undelete(ids), store: t.store },
        {
          ...request(t),
          checkpoint: read?.checkpoint ?? t.checkpoint,
          rewindId,
          acceptAutomation: false,
          acceptUnmask,
        },
      );

    const outcome = await undo(false);

    if (outcome.undone) throw new Error('undone');
    expect(outcome.refusal.code).toBe('REWIND_PREDATES_ERASURE');
    expect(outcome.refusal.message).toContain('DataOps masked Account.PersonEmail');
    expect(personOf(t)).toBeUndefined();
    // The way it names brings the person back.
    expect(await undo(true)).toMatchObject({ undone: true });
    expect(personOf(t)).toMatchObject({ PersonEmail: REAL.PersonEmail });
  });

  it('writes nothing of the contact of one masked through its account, and still gives back the email of a contact of a business account', async () => {
    const t = await personAccounts();
    clock.now = SINCE;
    t.org.edit('Account', account(9), { PersonEmail: 'masked@example.invalid' }, COLLEAGUE);
    t.org.edit('Contact', contact(1), { Email: 'typed.by.hand@corp-sample.test' }, COLLEAGUE);
    await masking(t, ['Account.PersonEmail'], SINCE + 1_000);

    const diff = await previewed(t);

    expect(diff.maskedSince?.fields).toEqual(['Account.PersonEmail']);
    resultOf(await rewound(t, diff.previewId));
    expect(personOf(t)).toMatchObject({ PersonEmail: 'masked@example.invalid' });
    const emails = Object.fromEntries(t.org.all('Contact').map((row) => [row.Id, row.Email]));
    expect(emails[contact(9)]).toBe('masked@example.invalid');
    expect(emails[contact(1)]).toBe('one@corp-sample.test');
  });
});

describe('a rewind to a checkpoint taken while a masking held, given back since by its own restore', () => {
  const FIELDS_MASKED = ['Account.Name', 'Contact.LastName'];
  /** Masked before the take, its snapshot put back after it. */
  async function givenBack(): Promise<Taken> {
    const t = await taken();
    const masked = {
      fields: FIELDS_MASKED,
      run: 'run-1',
      rows: { Account: '3-a1', Contact: '3-b2' },
    };
    const root = t.store.root;
    await markDataChange(ORG_ID, { kind: 'masked', ...masked }, { root, now: new Date(LONG_AGO) });
    maskedSince(t);
    await markDataChange(ORG_ID, { kind: 'restored', ...masked }, { root, now: new Date(SINCE) });
    return t;
  }

  it('counts the masking again, whose values it gives back, as it begins to write', async () => {
    const t = await givenBack();
    await expect(dataChangesOf(t.folder, t.store.root)).resolves.toEqual([]);
    const diff = await previewed(t);
    await expect(dataChangesOf(t.folder, t.store.root)).resolves.toEqual([]);

    resultOf(await rewound(t, diff.previewId));

    const [again, ...others] = await dataChangesOf(t.folder, t.store.root);
    expect(again).toMatchObject({ kind: 'masked', fields: FIELDS_MASKED });
    expect(Date.parse(again?.at ?? '')).toBeGreaterThan(PREVIEWED);
    expect(others).toEqual([]);
  });

  it('sets nothing aside in the next rewind to it, which holds the masked values too, and counts for a checkpoint of before the masking', async () => {
    const t = await givenBack();
    resultOf(await rewound(t, (await previewed(t)).previewId));
    clock.now += 60_000;
    t.org.edit('Account', account(1), { Name: 'Renamed since' }, COLLEAGUE);

    const diff = await previewed(t);

    expect(diff.maskedSince).toBeUndefined();
    expect(diff.objects.find((o) => o.objectApiName === 'Account')?.toGiveBack.records).toBe(1);
    resultOf(await rewound(t, diff.previewId));
    expect(stateOf(t.org).live).toEqual(t.atCheckpoint.live);
    const [readFrom, takenAt] = [LONG_AGO - 2_000, LONG_AGO - 1_000].map((ms) =>
      new Date(ms).toISOString(),
    );
    const before = { ...t.checkpoint, readFrom: readFrom ?? '', takenAt: takenAt ?? '' };
    const marks = await dataChangesOf(t.folder, t.store.root);
    expect(changedSince(marks, before).maskedSince?.fields).toEqual(FIELDS_MASKED);
  });

  it('is undone without a word of a masking since, DataOps having masked nothing since it', async () => {
    const t = await givenBack();
    const beforeRewind = stateOf(t.org).live;
    const { rewindId } = resultOf(await rewound(t, (await previewed(t)).previewId));
    clock.now += 60_000;

    const read = await t.store.read(t.checkpoint.checkpointId);
    const outcome = await undoCheckpoint(
      { org: t.org, undelete: (ids) => t.org.undelete(ids), store: t.store },
      {
        ...request(t),
        checkpoint: read?.checkpoint ?? t.checkpoint,
        rewindId,
        acceptAutomation: false,
      },
    );

    expect(outcome).toMatchObject({ undone: true, result: { status: 'success' } });
    expect(stateOf(t.org).live).toEqual(beforeRewind);
  });

  describe('and undone', () => {
    /** The rewind undone once `then` was done since, beside a checkpoint of the real values taken before it. */
    async function undoneOnce(then: (t: Taken) => void | Promise<void> = () => undefined) {
      const t = await givenBack();
      clock.now += 60_000;
      const later = await takenBeside(t, 'Once restored');
      const { rewindId } = resultOf(await rewound(t, (await previewed(t)).previewId));
      clock.now += 60_000;
      await then(t);
      const undo = async (accepted: { acceptUnmask?: true } = {}) => {
        const read = await t.store.read(t.checkpoint.checkpointId);
        const outcome = await undoCheckpoint(
          { org: t.org, undelete: (ids) => t.org.undelete(ids), store: t.store },
          {
            ...request(t),
            checkpoint: read?.checkpoint ?? t.checkpoint,
            rewindId,
            acceptAutomation: false,
            ...accepted,
          },
        );
        if (!outcome.undone) throw new Error(outcome.refusal.message);
        clock.now += 60_000;
        return outcome.result.status;
      };
      return { t, undo, asked: async () => (await previewed(later)).maskedSince };
    }

    it('asks nothing of a checkpoint of the real values: the undo took the masked ones back', async () => {
      const { t, undo, asked } = await undoneOnce();
      expect((await asked())?.fields).toEqual(FIELDS_MASKED);

      await expect(undo()).resolves.toBe('success');

      await expect(asked()).resolves.toBeUndefined();
      await expect(dataChangesOf(t.folder, t.store.root)).resolves.toEqual([]);
    });

    it('still asks when the undo left a record someone changed since', async () => {
      const { undo, asked } = await undoneOnce((t) =>
        t.org.edit('Account', account(1), { Name: 'Renamed since' }, COLLEAGUE),
      );

      await expect(undo()).resolves.toBe('partial');

      // The contacts are back: of the accounts alone, one is masked for all it knows.
      expect((await asked())?.fields).toEqual(['Account.Name']);
    });

    it('still asks of the fields a backup kept while that masking held was restored to since, in a record the rewind had not written', async () => {
      const { undo, asked } = await undoneOnce(async (t) => {
        await markDataChange(
          ORG_ID,
          { kind: 'restoring', from: t.checkpoint.readFrom, fields: ['Contact.LastName'] },
          { root: t.store.root, now: new Date(clock.now) },
        );
        t.org.edit('Contact', contact(2), { LastName: 'Masked too' }, COLLEAGUE);
      });

      await expect(undo()).rejects.toThrow('Contact.LastName');
      await expect(undo({ acceptUnmask: true })).resolves.toBe('success');

      expect((await asked())?.fields).toEqual(['Contact.LastName']);
    });
  });

  it('counts it for the objects it is limited to alone', async () => {
    const t = await givenBack();
    const diff = await previewed(t);

    resultOf(await rewound(t, diff.previewId, { request: { objects: ['Account'] } }));

    await expect(dataChangesOf(t.folder, t.store.root)).resolves.toMatchObject([
      { fields: ['Account.Name'] },
    ]);
  });
});

describe('a record made again after a masking', () => {
  it('goes without the field masked since, named so apart from one its owner stopped comparing, and gets it once a rewind gives the masked values back', async () => {
    const t = await taken();
    await t.store.update(t.checkpoint.checkpointId, (held) => ({
      ...held,
      ignoredFields: ['Account.Name'],
    }));
    await masking(t, ['Account.Industry'], SINCE);
    clock.now = SINCE + 10 * 60_000;
    t.org.trash('Account', account(3), COLLEAGUE);
    t.org.purge(account(3));

    const read = await previewed(t);
    const result = resultOf(
      await rewound(t, read.previewId, { request: { acceptRecreate: true } }),
    );

    const made = result.recreated?.find((object) => object.objectApiName === 'Account');
    expect(made).toMatchObject({ created: 1, withoutMasked: ['Industry'] });
    expect([...(made?.without ?? [])].sort()).toEqual(['Industry', 'Name']);
    const remade = t.org.creates.find((call) => call.objectApiName === 'Account')?.records[0];
    expect(remade).not.toHaveProperty('Industry');

    clock.now += 60_000;
    const again = await preview(t, { acceptUnmask: true });
    if (!again.previewed) throw new Error(again.refusal.message);
    resultOf(await rewound(t, again.diff.previewId, { request: { acceptUnmask: true } }));

    expect(t.org.all('Account').map((row) => row.Industry)).toEqual(['Energy', 'Energy', 'Energy']);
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

describe('a rewind after a masking, of records deleted since the checkpoint', () => {
  /** The ids of an object's records, live or in the recycle bin. */
  const live = (t: Taken, objectApiName: string): string[] =>
    t.org.all(objectApiName).map((row) => String(row.Id));
  const binned = (t: Taken, objectApiName: string): string[] =>
    t.org.inBin(objectApiName).map((row) => String(row.Id));
  /** Per object, why the preview leaves records as they are. */
  const cannotOf = (diff: { objects: Array<{ objectApiName: string; cannotUndo: unknown[] }> }) =>
    Object.fromEntries(
      diff.objects
        .filter((object) => object.cannotUndo.length > 0)
        .map((object) => [object.objectApiName, object.cannotUndo]),
    );
  /** When the masking ended, on this machine's clock: a second after the first deletion. */
  const MASKED = SINCE + 1_000;

  it('leaves in the recycle bin a contact deleted before the masking, which would come back unmasked, and brings back one deleted after it', async () => {
    const t = await taken();
    // Deleted before the masking read it: it sits in the bin with the
    // values it had, which the masking never reached.
    clock.now = SINCE;
    t.org.trash('Contact', contact(1), COLLEAGUE);
    await masking(t, ['Contact.LastName'], MASKED);
    // Deleted once the masking had ended: what the bin holds of it is masked.
    clock.now = MASKED + 10 * 60_000;
    t.org.trash('Contact', contact(3), COLLEAGUE);

    const outcome = await preview(t);

    if (!outcome.previewed) throw new Error(outcome.refusal.message);
    expect(cannotOf(outcome.diff)).toEqual({
      Contact: [{ reason: 'deletedBeforeMasking', count: 1 }],
    });
    expect(
      outcome.diff.objects.find((object) => object.objectApiName === 'Contact')?.toBringBack,
    ).toMatchObject({ inBin: 1 });
    expect(outcome.refusal).toBeUndefined();

    const asked: string[] = [];
    const result = resultOf(
      await rewound(t, outcome.diff.previewId, {
        deps: {
          undelete: (ids) => {
            asked.push(...ids);
            return t.org.undelete(ids);
          },
        },
      }),
    );

    expect(asked).toEqual([contact(3)]);
    expect(binned(t, 'Contact')).toEqual([contact(1)]);
    expect(live(t, 'Contact')).toContain(contact(3));
    // Left as it is, and said with why: the rewind did not take it back.
    expect(result.status).toBe('partial');
    expect(result.residual).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          objectApiName: 'Contact',
          reason: 'kept',
          count: 1,
          message: DELETED_BEFORE_MASKING_WORDS,
        }),
      ]),
    );
  });

  it('leaves in the recycle bin a contact deleted since a masking killed on its way began, which it may never have reached', async () => {
    const t = await taken();
    // The line kept before its first write of contacts, and none after it.
    await markDataChange(
      ORG_ID,
      { kind: 'masking', fields: ['Contact.LastName'], run: 'run-1' },
      { root: t.store.root, now: new Date(SINCE) },
    );
    clock.now = SINCE + 60 * 60_000;
    t.org.trash('Contact', contact(3), COLLEAGUE);

    const outcome = await preview(t);

    if (!outcome.previewed) throw new Error(outcome.refusal.message);
    expect(cannotOf(outcome.diff)).toEqual({
      Contact: [{ reason: 'deletedBeforeMasking', count: 1 }],
    });

    resultOf(await rewound(t, outcome.diff.previewId));

    expect(binned(t, 'Contact')).toEqual([contact(3)]);
  });

  it('leaves an account in the bin with the contacts its delete took along before the masking, which its undelete would bring back', async () => {
    const t = await taken();
    clock.now = SINCE;
    t.org.trash('Account', account(2), COLLEAGUE);
    await masking(t, ['Contact.LastName'], MASKED);

    const outcome = await preview(t);

    if (!outcome.previewed) throw new Error(outcome.refusal.message);
    expect(cannotOf(outcome.diff)).toEqual({
      Account: [{ reason: 'deletedBeforeMasking', count: 1 }],
      Contact: [{ reason: 'deletedBeforeMasking', count: 2 }],
    });

    resultOf(await rewound(t, outcome.diff.previewId));

    expect(binned(t, 'Account')).toEqual([account(2)]);
    expect(binned(t, 'Contact').sort()).toEqual([contact(1), contact(2)]);
  });

  it('brings them back with the values from before the masking when asked to unmask', async () => {
    const t = await taken();
    clock.now = SINCE;
    t.org.trash('Contact', contact(1), COLLEAGUE);
    await masking(t, ['Contact.LastName'], MASKED);

    const outcome = await preview(t, { acceptUnmask: true });

    if (!outcome.previewed) throw new Error(outcome.refusal.message);
    expect(cannotOf(outcome.diff)).toEqual({});

    resultOf(await rewound(t, outcome.diff.previewId, { request: { acceptUnmask: true } }));

    expect(binned(t, 'Contact')).toEqual([]);
    expect(stateOf(t.org).live).toEqual(t.atCheckpoint.live);
  });
});

describe('a rewind after a masking of a field its owner stopped comparing', () => {
  const MASKED = SINCE + 1_000;
  const live = (t: Taken, id: string): Record<string, unknown> | undefined =>
    t.org.all('Contact').find((row) => row.Id === id && row.IsDeleted !== true);

  /** The checkpoint once its owner stopped comparing `field`. */
  async function aside(field: string): Promise<Taken> {
    const t = await taken();
    const checkpoint = await t.store.update(t.checkpoint.checkpointId, (held) => ({
      ...held,
      ignoredFields: [field],
    }));
    return { ...t, checkpoint };
  }

  it('says it masked, and leaves in the recycle bin a contact deleted before the masking, which would come back with its name', async () => {
    const t = await aside('Contact.LastName');
    clock.now = SINCE;
    t.org.trash('Contact', contact(1), COLLEAGUE);
    await masking(t, ['Contact.LastName'], MASKED);
    clock.now = MASKED + 10 * 60_000;
    t.org.trash('Contact', contact(3), COLLEAGUE);

    const diff = await previewed(t);
    const result = resultOf(await rewound(t, diff.previewId));

    expect(diff.maskedSince).toEqual({
      fields: [],
      notCompared: ['Contact.LastName'],
      at: new Date(MASKED).toISOString(),
      maskedAt: { 'Contact.LastName': new Date(MASKED).toISOString() },
    });
    expect(t.org.inBin('Contact').map((row) => row.Id)).toEqual([contact(1)]);
    expect(live(t, contact(3))).toBeDefined();
    expect(result.residual).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          objectApiName: 'Contact',
          count: 1,
          message: DELETED_BEFORE_MASKING_WORDS,
        }),
      ]),
    );
  });

  it('brings that contact back, with the name it was deleted with, once asked to unmask', async () => {
    const t = await aside('Contact.LastName');
    const name = live(t, contact(1))?.LastName;
    clock.now = SINCE;
    t.org.trash('Contact', contact(1), COLLEAGUE);
    await masking(t, ['Contact.LastName'], MASKED);

    const diff = await previewed(t, { acceptUnmask: true });
    const result = resultOf(await rewound(t, diff.previewId, { request: { acceptUnmask: true } }));

    expect(diff.maskedSince).toMatchObject({ notCompared: ['Contact.LastName'], givenBack: true });
    expect(result.status).toBe('success');
    expect(live(t, contact(1))?.LastName).toBe(name);
  });

  it('makes a record again without it, named as masked, and writes it once it is compared again and the rewind asked to unmask', async () => {
    const t = await aside('Account.Industry');
    await masking(t, ['Account.Industry'], SINCE);
    clock.now = SINCE + 10 * 60_000;
    t.org.trash('Account', account(3), COLLEAGUE);
    t.org.purge(account(3));

    const read = await previewed(t);
    const result = resultOf(
      await rewound(t, read.previewId, { request: { acceptRecreate: true } }),
    );

    const made = result.recreated?.find((object) => object.objectApiName === 'Account');
    expect(made).toMatchObject({ created: 1, without: ['Industry'], withoutMasked: ['Industry'] });
    const remade = t.org.creates.find((call) => call.objectApiName === 'Account')?.records[0];
    expect(remade).not.toHaveProperty('Industry');

    // The way out its line names: compared again, and the rewind asked to unmask.
    const checkpoint = await t.store.update(t.checkpoint.checkpointId, (held) => ({
      ...held,
      ignoredFields: [],
    }));
    const again = { ...t, checkpoint };
    clock.now += 60_000;
    const next = await previewed(again, { acceptUnmask: true });
    resultOf(await rewound(again, next.previewId, { request: { acceptUnmask: true } }));

    expect(t.org.all('Account').map((row) => row.Industry)).toEqual(['Energy', 'Energy', 'Energy']);
  });
});

describe('a rewind after two maskings, each of another object', () => {
  const MINUTE = 60_000;

  /** Accounts' industry not compared, contacts' name compared: `first` masked, a contact deleted, then `second` masked. */
  async function maskedAround(first: string, second: string): Promise<Taken> {
    const t = await taken();
    const checkpoint = await t.store.update(t.checkpoint.checkpointId, (held) => ({
      ...held,
      ignoredFields: ['Account.Industry'],
    }));
    await masking(t, [first], SINCE);
    clock.now = SINCE + 10 * MINUTE;
    t.org.trash('Contact', contact(1), COLLEAGUE);
    await masking(t, [second], SINCE + 20 * MINUTE);
    clock.now = SINCE + 30 * MINUTE;
    return { ...t, checkpoint };
  }
  const binned = (t: Taken): string[] => t.org.inBin('Contact').map((row) => String(row.Id));

  it('brings back a contact deleted once the contacts were masked, whatever was masked of the accounts since', async () => {
    const t = await maskedAround('Contact.LastName', 'Account.Industry');

    const diff = await previewed(t);
    const result = resultOf(await rewound(t, diff.previewId));

    expect(diff.objects.flatMap((object) => object.cannotUndo)).toEqual([]);
    expect(binned(t)).toEqual([]);
    expect(result.status).toBe('success');
  });

  it('leaves in the recycle bin one deleted before the contacts were masked, whatever was masked of the accounts before', async () => {
    const t = await maskedAround('Account.Industry', 'Contact.LastName');

    const diff = await previewed(t);
    const result = resultOf(await rewound(t, diff.previewId));

    expect(diff.objects.find((object) => object.objectApiName === 'Contact')?.cannotUndo).toEqual([
      { reason: 'deletedBeforeMasking', count: 1 },
    ]);
    expect(binned(t)).toEqual([contact(1)]);
    expect(result.status).toBe('partial');
  });
});

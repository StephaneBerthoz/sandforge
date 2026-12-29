import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import {
  COLLEAGUE,
  ORG_ID,
  PersonAccountTestOrg,
  RewindTestOrg,
  SINCE,
  T0,
  account,
  baseRecords,
  clock,
  contact,
  previewed,
  removeTaken,
  resultOf,
  rewound,
  stateOf,
  taken,
  type Taken,
} from '../../test/rewindTestOrg.js';
import { markDataChange, type DataChange } from './dataChangeMarks.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * What a rewind asks of the fields masked since its checkpoint: those a
 * record of the org says it would write a value from before the masking back
 * in, and no other. This machine's clock goes with the org's, a masking being
 * dated on the one and a record on the other.
 */

const MASKING = SINCE + 10 * 60_000;
const MASKED = MASKING + 60_000;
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

async function said(t: Taken, change: DataChange): Promise<void> {
  await markDataChange(ORG_ID, change, { root: t.store.root, now: new Date(clock.now) });
}

/** A masking of names by `run`, writing what `write` does, from MASKING to MASKED. */
async function masking(
  t: Taken,
  write: (org: RewindTestOrg) => void,
  fields: string[] = [NAME],
  begins = true,
): Promise<void> {
  at(MASKING);
  if (begins) await said(t, { kind: 'masking', fields, run: 'run-1' });
  at(MASKING + 30_000);
  write(t.org);
  at(MASKED);
  await said(t, { kind: 'masked', fields, run: 'run-1' });
  at(MASKED + 10 * 60_000);
}

const named = (org: RewindTestOrg, n: number, Name: string): void =>
  org.edit('Account', account(n), { Name });

describe('a rewind after a masking whose values are back', () => {
  it('asks nothing of a field every record holds as the checkpoint does, its restore unproven, and gives back what someone changed in it since', async () => {
    const t = await taken();
    await masking(t, (org) => named(org, 1, 'Masked'));
    // Its snapshot put back in part, which no line can say the masking lifted by.
    named(t.org, 1, 'Account one');
    at(clock.now + 60_000);

    expect((await previewed(t)).maskedSince).toBeUndefined();

    // Someone since, on a record the masking may have reached: in doubt, asked.
    t.org.edit('Account', account(3), { Name: 'Renamed since' }, COLLEAGUE);
    at(clock.now + 60_000);
    expect((await previewed(t)).maskedSince?.fields).toEqual([NAME]);
  });

  it('gives back the change someone made before the masking began in a record its filter left out, without a question', async () => {
    const t = await taken();
    at(SINCE);
    t.org.edit('Account', account(3), { Name: 'Renamed' }, COLLEAGUE);
    await masking(t, (org) => named(org, 1, 'Masked'));
    named(t.org, 1, 'Account one');
    at(clock.now + 60_000);

    const diff = await previewed(t);

    expect(diff.maskedSince).toBeUndefined();
    expect(diff.objects.find((o) => o.objectApiName === 'Account')?.toGiveBack.records).toBe(1);
    expect(resultOf(await rewound(t, diff.previewId)).status).toBe('success');
    expect(stateOf(t.org).live).toEqual(t.atCheckpoint.live);
  });

  it('asks of it, and sets it aside in every record, while one record is masked', async () => {
    const t = await taken();
    at(SINCE);
    t.org.edit('Account', account(3), { Name: 'Renamed' }, COLLEAGUE);
    await masking(
      t,
      (org) => {
        named(org, 1, 'Masked');
        org.edit('Contact', contact(1), { LastName: 'Masked' });
      },
      [NAME, 'Contact.LastName'],
    );
    t.org.edit('Contact', contact(1), { LastName: 'One' });
    at(clock.now + 60_000);

    const diff = await previewed(t);

    // The contacts are back as they were: the accounts alone are asked about.
    const ended = new Date(MASKED).toISOString();
    expect(diff.maskedSince).toEqual({ fields: [NAME], at: ended, maskedAt: { [NAME]: ended } });
    resultOf(await rewound(t, diff.previewId));
    expect(t.org.all('Account').map((row) => row.Name)).toEqual(
      expect.arrayContaining(['Masked', 'Renamed']),
    );
  });

  it('asks of a change that may be the masking’s: one no line says when it began, and one dated by clocks too far apart', async () => {
    const t = await taken();
    at(SINCE);
    t.org.edit('Account', account(3), { Name: 'Renamed' }, COLLEAGUE);
    await masking(t, () => undefined, [NAME], false);
    expect((await previewed(t)).maskedSince?.fields).toEqual([NAME]);

    const other = await taken();
    at(SINCE);
    other.org.edit('Account', account(3), { Name: 'Renamed' }, COLLEAGUE);
    await masking(other, () => undefined);
    expect((await previewed(other)).maskedSince).toBeUndefined();
    vi.setSystemTime(clock.now + 60 * 60_000);
    expect((await previewed(other)).maskedSince?.fields).toEqual([NAME]);
  });

  it('asks of the object while the recycle bin holds a record the masking never read, or one is gone for good, and no more once it was masked and put back', async () => {
    const t = await taken();
    at(SINCE);
    t.org.trash('Account', account(3), COLLEAGUE);
    await masking(t, () => undefined);
    expect((await previewed(t)).maskedSince?.fields).toEqual([NAME]);
    t.org.purge(account(3));
    expect((await previewed(t)).maskedSince?.fields).toEqual([NAME]);

    const after = await taken();
    await masking(after, () => undefined);
    after.org.trash('Account', account(3), COLLEAGUE);
    at(clock.now + 60_000);
    expect((await previewed(after)).maskedSince).toBeUndefined();
  });

  it('asks all the same when the org would not answer the read', async () => {
    const t = await taken();
    await masking(t, () => undefined);
    const query = t.org.query.bind(t.org);
    const request = t.org.request.bind(t.org);
    const refused = (soql: string): boolean =>
      /IsDeleted, SystemModstamp, CreatedDate, Name/.test(soql);
    t.org.query = async (soql, options) => {
      if (refused(soql)) throw new Error('QUERY_TIMEOUT');
      return query(soql, options);
    };
    t.org.request = async (asked) => {
      if (refused(decodeURIComponent(JSON.stringify(asked)).replaceAll('+', ' '))) {
        throw new Error('QUERY_TIMEOUT');
      }
      return request(asked);
    };

    expect((await previewed(t)).maskedSince?.fields).toEqual([NAME]);
  });

  it('reads a person’s account whatever its date, its contact alone being dated by a masking of the contacts', async () => {
    const REAL = { PersonEmail: 'ada@corp-sample.test', LastName: 'Real' };
    const t = await taken((org) => {
      baseRecords(org);
      org.addPersonAccount({ Id: account(9), Name: 'Ada Real', ...REAL }, contact(9));
    }, new PersonAccountTestOrg());
    const person = t.org.all('Account').find((row) => row.Id === account(9));
    const dated = person?.SystemModstamp;
    await masking(
      t,
      (org) => org.edit('Contact', contact(9), { Email: 'masked@example.invalid' }),
      ['Contact.Email'],
    );
    if (person) person.SystemModstamp = dated;

    expect((await previewed(t)).maskedSince?.fields).toContain('Account.PersonEmail');
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OrgCheckpoint, RewindDiff } from '@sandforge/shared';

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import {
  COLLEAGUE,
  FIELDS,
  ORG_ID,
  PERSON_FIELDS,
  RewindTestOrg,
  SINCE,
  T0,
  account,
  clock,
  contact,
  previewed,
  removeTaken,
  request,
  resultOf,
  rewound,
  stateOf,
  taken,
  writable,
  type Taken,
} from '../../test/rewindTestOrg.js';
import { insertFieldsFrom, type CheckpointDescribe } from './checkpointFields.js';
import { markDataChange } from './dataChangeMarks.js';
import { leftRequired, madeUpFor, requiredAsideOf } from './remadeRequired.js';
import { undoCheckpoint } from './undoCheckpoint.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * A record made again without a field Salesforce requires, since a masking
 * wrote over it or its owner stopped comparing it: the org refused it,
 * `REQUIRED_FIELD_MISSING`, after a preview that counted it to make again.
 */

beforeEach(() => {
  clock.now = T0;
});

afterEach(() => {
  removeTaken();
  vi.mocked(getJsforceConnection).mockReset();
});

const required = (name: string, type = 'string', extra: Record<string, unknown> = {}): unknown =>
  writable(name, type, { nillable: false, defaultedOnCreate: false, length: 80, ...extra });

/** An org that makes no contact without a last name, a level, or an account a name. */
class StrictOrg extends RewindTestOrg {
  constructor(contactFields: unknown[] = [], fields: Record<string, unknown[]> = FIELDS) {
    const without = (object: string, name: string): unknown[] =>
      fields[object].filter((field) => (field as { name: string }).name !== name);
    const described = {
      ...fields,
      Account: [...without('Account', 'Name'), required('Name', 'string', { length: 255 })],
      Contact: [...without('Contact', 'LastName'), required('LastName'), ...contactFields],
    };
    super({ fields: described });
    this.refuseCreate = (objectApiName, record) => {
      const missing = (
        described[objectApiName as keyof typeof described] as CheckpointDescribe['fields']
      )
        .filter((field) => field.createable && field.nillable === false)
        .map((field) => field.name)
        .filter((name) => (record[name] ?? null) === null);
      if (missing.length === 0) return undefined;
      return {
        statusCode: 'REQUIRED_FIELD_MISSING',
        message: `Required fields are missing: [${missing.join(', ')}]`,
        fields: missing,
      };
    };
  }
}

/** The values the contacts and the accounts of the checkpoint hold. */
function people(org: RewindTestOrg): void {
  org.add('Account', { Id: account(1), Name: 'Account one', Industry: 'Energy' });
  org.add('Contact', { Id: contact(1), LastName: 'Ada', AccountId: account(1), Level__c: 'High' });
  org.add('Contact', { Id: contact(2), LastName: 'Grace', AccountId: account(1), Level__c: 'Low' });
}

async function masking(t: Taken, fields: string[]): Promise<void> {
  clock.now = SINCE;
  await markDataChange(
    ORG_ID,
    { kind: 'masked', fields },
    { root: t.store.root, now: new Date(SINCE) },
  );
  clock.now = SINCE + 10 * 60_000;
}

/** A colleague deleted `id`, and the recycle bin no longer holds it. */
function gone(t: Taken, objectApiName: string, id: string): void {
  t.org.trash(objectApiName, id, COLLEAGUE);
  t.org.purge(id);
}

const objectOf = (diff: RewindDiff, name: string) =>
  diff.objects.find((object) => object.objectApiName === name);

/** The checkpoint of `t` with the fields its owner stops comparing. */
async function notComparing(t: Taken, ignoredFields: string[]): Promise<Taken> {
  const checkpoint = await t.store.update(t.checkpoint.checkpointId, (held: OrgCheckpoint) => ({
    ...held,
    ignoredFields,
  }));
  return { ...t, checkpoint };
}

describe('a rewind that makes a record again whose required field was masked since', () => {
  it('counts it apart in the preview, makes it with a made-up value in that field, and says so', async () => {
    const t = await taken(people, new StrictOrg());
    await masking(t, ['Contact.LastName']);
    gone(t, 'Contact', contact(1));

    const diff = await previewed(t);

    expect(objectOf(diff, 'Contact')).toMatchObject({
      toRecreate: 1,
      toRecreateRequired: { madeUp: { count: 1, fields: ['LastName'] } },
    });
    expect(objectOf(diff, 'Contact')?.toRecreateRequired?.refused).toBeUndefined();

    const result = resultOf(
      await rewound(t, diff.previewId, { request: { acceptRecreate: true } }),
    );

    const made = result.recreated?.find((object) => object.objectApiName === 'Contact');
    expect(made).toMatchObject({ planned: 1, created: 1, refused: 0, madeUp: ['LastName'] });
    // Written, and so not among those the record goes without.
    expect(made?.without ?? []).not.toContain('LastName');
    const sent = t.org.creates.find((call) => call.objectApiName === 'Contact')?.records[0];
    expect(sent?.LastName).toMatch(/^fake_[0-9a-f]{8}$/);
    expect(result.status).toBe('success');
  });

  it('gives the record the name the checkpoint holds once the next rewind is asked to unmask', async () => {
    const t = await taken(people, new StrictOrg());
    await masking(t, ['Contact.LastName']);
    gone(t, 'Contact', contact(1));
    const diff = await previewed(t);
    resultOf(await rewound(t, diff.previewId, { request: { acceptRecreate: true } }));

    clock.now += 60_000;
    const next = await previewed(t, { acceptUnmask: true });
    resultOf(await rewound(t, next.previewId, { request: { acceptUnmask: true } }));

    expect(
      t.org
        .all('Contact')
        .map((row) => row.LastName)
        .sort(),
    ).toEqual(['Ada', 'Grace']);
  });

  it('makes nothing up when the rewind is asked to unmask: the record has its own name', async () => {
    const t = await taken(people, new StrictOrg());
    await masking(t, ['Contact.LastName']);
    gone(t, 'Contact', contact(1));

    const diff = await previewed(t, { acceptUnmask: true });
    const result = resultOf(
      await rewound(t, diff.previewId, { request: { acceptRecreate: true, acceptUnmask: true } }),
    );

    expect(objectOf(diff, 'Contact')?.toRecreateRequired).toBeUndefined();
    expect(result.recreated?.[0]).toMatchObject({ created: 1 });
    expect(result.recreated?.[0]?.madeUp).toBeUndefined();
    expect(
      t.org
        .all('Contact')
        .map((row) => row.LastName)
        .sort(),
    ).toEqual(['Ada', 'Grace']);
  });

  it('is undone as any record made again: deleted, nothing made up left in the org', async () => {
    const t = await taken(people, new StrictOrg());
    await masking(t, ['Contact.LastName']);
    gone(t, 'Contact', contact(1));
    const before = stateOf(t.org).live;
    const diff = await previewed(t);
    const result = resultOf(
      await rewound(t, diff.previewId, { request: { acceptRecreate: true } }),
    );

    clock.now += 60_000;
    const read = await t.store.read(t.checkpoint.checkpointId);
    const outcome = await undoCheckpoint(
      { org: t.org, undelete: (ids) => t.org.undelete(ids), store: t.store },
      {
        ...request(t),
        checkpoint: read?.checkpoint ?? t.checkpoint,
        rewindId: result.rewindId,
        acceptAutomation: false,
      },
    );

    expect(outcome).toMatchObject({ undone: true, result: { status: 'success' } });
    expect(stateOf(t.org).live).toEqual(before);
  });

  it('keeps the contacts of an account made again: the account has a made-up name, not a refusal', async () => {
    const t = await taken(people, new StrictOrg());
    await masking(t, ['Account.Name']);
    gone(t, 'Account', account(1));

    const diff = await previewed(t);
    const result = resultOf(
      await rewound(t, diff.previewId, { request: { acceptRecreate: true } }),
    );

    expect(objectOf(diff, 'Account')?.toRecreateRequired).toEqual({
      madeUp: { count: 1, fields: ['Name'] },
    });
    expect(result.recreated?.find((o) => o.objectApiName === 'Contact')).toMatchObject({
      created: 2,
      refused: 0,
    });
    const [made] = t.org.all('Account');
    expect(made.Name).toMatch(/^fake_/);
    expect(t.org.all('Contact').map((row) => row.AccountId)).toEqual([made.Id, made.Id]);
  });
});

describe('a record made again whose required field nothing can be made up for', () => {
  const LEVEL = required('Level__c', 'picklist');

  it('is said to be refused in the preview, with --accept-unmask the way out that works', async () => {
    const t = await taken(people, new StrictOrg([LEVEL]));
    await masking(t, ['Contact.LastName', 'Contact.Level__c']);
    gone(t, 'Contact', contact(1));

    const diff = await previewed(t);

    // Refused for the level: the name made up beside it saves no record.
    expect(objectOf(diff, 'Contact')?.toRecreateRequired).toEqual({
      refused: { count: 1, fields: ['Level__c'], masked: ['Level__c'] },
    });
    const result = resultOf(
      await rewound(t, diff.previewId, { request: { acceptRecreate: true } }),
    );
    expect(result.recreated?.[0]).toMatchObject({ created: 0, refused: 1 });
    expect(result.recreated?.[0]?.reasons.join(' ')).toContain('REQUIRED_FIELD_MISSING');

    clock.now += 60_000;
    const next = await previewed(t, { acceptUnmask: true });
    expect(objectOf(next, 'Contact')?.toRecreateRequired).toBeUndefined();
    const again = resultOf(
      await rewound(t, next.previewId, { request: { acceptRecreate: true, acceptUnmask: true } }),
    );
    expect(again.recreated?.[0]).toMatchObject({ created: 1, refused: 0 });
  });

  it('is said to be refused for a field its owner stopped comparing, and is made once it is compared again', async () => {
    const t = await notComparing(await taken(people, new StrictOrg()), ['Contact.LastName']);
    clock.now = SINCE;
    gone(t, 'Contact', contact(1));

    const diff = await previewed(t);

    expect(objectOf(diff, 'Contact')?.toRecreateRequired).toEqual({
      refused: { count: 1, fields: ['LastName'] },
    });
    const result = resultOf(
      await rewound(t, diff.previewId, { request: { acceptRecreate: true } }),
    );
    expect(result.recreated?.[0]).toMatchObject({ created: 0, refused: 1 });

    const compared = await notComparing(t, []);
    clock.now += 60_000;
    const next = await previewed(compared);
    expect(objectOf(next, 'Contact')?.toRecreateRequired).toBeUndefined();
    const again = resultOf(
      await rewound(compared, next.previewId, { request: { acceptRecreate: true } }),
    );
    expect(again.recreated?.[0]).toMatchObject({ created: 1, refused: 0 });
  });

  it('says nothing of a record whose checkpoint holds no value of the field', async () => {
    const t = await taken(
      (org) => {
        people(org);
        org.add('Contact', { Id: contact(3), LastName: 'Alan', AccountId: account(1) });
      },
      new StrictOrg([writable('Level__c', 'picklist', { nillable: false })]),
    );
    await masking(t, ['Contact.Level__c']);
    gone(t, 'Contact', contact(3));

    const diff = await previewed(t);

    expect(objectOf(diff, 'Contact')).toMatchObject({ toRecreate: 1 });
    expect(objectOf(diff, 'Contact')?.toRecreateRequired).toBeUndefined();
  });
});

describe('requiredAsideOf', () => {
  const described = (fields: unknown[], name = 'Contact'): CheckpointDescribe =>
    ({ name, fields }) as CheckpointDescribe;
  const names = (fields: unknown[], aside: string[], name?: string): string[] =>
    requiredAsideOf(name ?? 'Contact', aside, described(fields, name)).map(({ field }) => field);

  it('names the fields Salesforce requires as a record is made, and none it fills in itself', () => {
    const fields = [
      required('LastName'),
      writable('FirstName'),
      required('Rank__c', 'picklist', { defaultedOnCreate: true }),
      required('Vip__c', 'boolean'),
    ];
    expect(names(fields, ['LastName', 'FirstName', 'Rank__c', 'Vip__c'])).toEqual(['LastName']);
    expect(names(fields, ['FirstName'])).toEqual([]);
  });

  it('names what an account needs by its kind, which the describe of an org with person accounts says of neither', () => {
    const fields = PERSON_FIELDS.Account;
    const aside = ['Name', 'LastName', 'FirstName', 'Industry'];
    const wanted = requiredAsideOf('Account', aside, described(fields, 'Account'));
    const masked = { objects: ['Account'], fields: aside.map((f) => `Account.${f}`), endedAt: '' };
    const row = { Id: account(1), Name: 'Ada Byron', LastName: 'Byron', FirstName: 'Ada' };

    expect(
      Object.keys(madeUpFor('Account', { ...row, IsPersonAccount: true }, wanted, masked)),
    ).toEqual(['LastName']);
    expect(
      Object.keys(
        madeUpFor('Account', { ...row, LastName: null, IsPersonAccount: false }, wanted, masked),
      ),
    ).toEqual(['Name']);
  });
});

describe('madeUpFor', () => {
  const FIELDS_ASIDE = [
    { field: 'LastName', type: 'string', length: 80 },
    { field: 'Born__c', type: 'date' },
    { field: 'Mail__c', type: 'email', length: 80 },
    { field: 'Short__c', type: 'email', length: 10 },
    { field: 'Phone__c', type: 'phone', length: 40 },
    { field: 'Code__c', type: 'string', length: 4 },
    { field: 'Price__c', type: 'currency' },
    { field: 'Level__c', type: 'picklist' },
    { field: 'Other__c', type: 'string' },
  ];
  const row = {
    Id: contact(1),
    LastName: 'Ada',
    Born__c: '1990-02-03',
    Mail__c: 'ada@example.com',
    Short__c: 'a@b.co',
    Phone__c: '0102030405',
    Code__c: 'AB12',
    Price__c: 12,
    Level__c: 'High',
    Other__c: 'x',
  };
  const masked = {
    objects: ['Contact'],
    fields: FIELDS_ASIDE.filter(({ field }) => field !== 'Other__c').map(
      ({ field }) => `Contact.${field}`,
    ),
    endedAt: '',
  };

  it('makes a value that says nothing of anyone, in the shape of its field, and no price nor choice of a list', () => {
    const made = madeUpFor('Contact', row, FIELDS_ASIDE, masked);

    expect(made).toEqual({
      LastName: expect.stringMatching(/^fake_[0-9a-f]{8}$/),
      Born__c: '1970-01-01',
      Mail__c: expect.stringMatching(/^fake_[0-9a-f]{8}@example\.invalid$/),
      Phone__c: expect.stringMatching(/^fake_[0-9a-f]{8}$/),
      Code__c: expect.stringMatching(/^[0-9a-f]{4}$/),
    });
    expect(leftRequired('Contact', row, FIELDS_ASIDE, masked)).toEqual([
      'Short__c',
      'Price__c',
      'Level__c',
      'Other__c',
    ]);
  });

  it('draws the value from the record and the field, never from what the checkpoint holds', () => {
    const one = madeUpFor('Contact', row, FIELDS_ASIDE, masked);
    const renamed = madeUpFor('Contact', { ...row, LastName: 'Byron' }, FIELDS_ASIDE, masked);
    const other = madeUpFor('Contact', { ...row, Id: contact(2) }, FIELDS_ASIDE, masked);

    expect(renamed.LastName).toBe(one.LastName);
    expect(other.LastName).not.toBe(one.LastName);
    expect(one.LastName).not.toBe(one.Phone__c);
  });

  it('makes nothing up without a masking since, or for a field the checkpoint holds empty', () => {
    expect(madeUpFor('Contact', row, FIELDS_ASIDE, undefined)).toEqual({});
    expect(madeUpFor('Contact', { Id: contact(1), LastName: null }, FIELDS_ASIDE, masked)).toEqual(
      {},
    );
  });
});

describe('insertFieldsFrom', () => {
  it('names, of the fields set aside, those the org requires', () => {
    const described = {
      name: 'Contact',
      fields: [...FIELDS.Contact.slice(0, -2), required('LastName'), writable('Title')],
    } as CheckpointDescribe;
    const insert = insertFieldsFrom(
      'Contact',
      ['LastName', 'Title'],
      ['Contact.LastName', 'Contact.Title'],
      described,
    );
    expect(insert.aside).toEqual(['LastName', 'Title']);
    expect(insert.required).toEqual([{ field: 'LastName', type: 'string', length: 80 }]);
  });
});
